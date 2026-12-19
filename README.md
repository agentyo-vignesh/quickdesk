# QuickDesk · AI-assisted support ticketing on AWS

A three-tier AWS project for freshers. Users raise support tickets; **Amazon Bedrock (Nova 2 Lite)** sets the
category and priority and drafts a reply for the support agent.

```
Users → Route 53 → CloudFront ─┬─ /        → S3 (frontend, private, OAC)
                               └─ /api/*   → VPC origin → internal ALB → EC2 Auto Scaling (Node.js API)
                                                                          ├─ RDS PostgreSQL (isolated subnets)
                                                                          ├─ Secrets Manager (DB password)
                                                                          └─ Bedrock (ticket triage)
GitHub → GitHub Actions → (OIDC) IAM role → S3 sync + CloudFront invalidation / ASG instance refresh
```

## Repository layout

```
quickdesk/
├── app/                      # API (Node.js 22, Express, pg, AWS SDK v3)
│   ├── src/server.js         # routes: /api/health, /api/health/db, /api/tickets
│   ├── src/db.js             # RDS connection: Secrets Manager + TLS, retry on password rotation
│   ├── src/auth.js           # agent key check for the dashboard routes
│   ├── src/triage.js         # Bedrock Converse call + safe JSON parsing
│   ├── db/schema.sql         # tickets table (created automatically at startup)
│   └── test/                 # node --test (no AWS or DB needed)
├── frontend/                 # static site served from S3 via CloudFront
├── infra/
│   ├── user-data.sh          # EC2 launch template user data (Ubuntu 24.04)
│   └── iam/                  # IAM policies: EC2 app role, GitHub OIDC trust, GitHub deploy
└── .github/workflows/deploy.yml   # test → deploy frontend + deploy API
```

## API

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | ALB health check (no DB call) |
| GET | `/api/health/db` | Checks this instance can reach RDS |
| POST | `/api/tickets` | `{name, email, subject, description}` → Bedrock triage → saved ticket |
| GET | `/api/tickets?limit=50` | Newest tickets for the agent dashboard (**agent key**) |
| PATCH | `/api/tickets/:id` | `{status: "Open" \| "In progress" \| "Resolved"}` (**agent key**) |
| GET | `/api/agent/check` | Checks an agent key (**agent key**) |

**Agent key.** Anyone can raise a ticket, but only agents can see or change tickets (they contain customer
names and emails). Agents type a shared key into the dashboard; the browser sends it in the `x-agent-key`
header. On AWS the key is stored in Secrets Manager; the app never has it in code or config files.

Every response has an `x-served-by` header with the instance ID and AZ, so you can watch the ALB spread requests.

If Bedrock is unreachable or returns bad output, the ticket is still saved with `category=Other`,
`priority=Medium`, `ai_status=failed`. The app never loses a ticket because of the AI call.

## Run locally

```bash
# PostgreSQL in Docker
docker run -d --name qd-pg -e POSTGRES_USER=qd -e POSTGRES_PASSWORD=qdpass -e POSTGRES_DB=quickdesk -p 5432:5432 postgres:16

cd app
npm install
npm test

# Uses your local AWS profile for Bedrock (needs model access in ap-south-1)
# Pick any local agent key; you type the same value into the dashboard.
export AGENT_KEY=choose-a-local-key
DB_USER=qd DB_PASSWORD=qdpass DB_SSL=false AWS_REGION=ap-south-1 npm start

curl -s localhost:3000/api/health
curl -s -X POST localhost:3000/api/tickets -H 'content-type: application/json' \
  -d '{"name":"Siya","email":"siya@example.com","subject":"Charged twice","description":"I was billed twice for December."}'
```

## Build it on AWS (console, region ap-south-1)

Step-by-step version with a check after every step: [docs/phase-2-aws-checklist.md](docs/phase-2-aws-checklist.md).

1. **VPC**: `10.0.0.0/16`, 2 AZs. Per AZ: public, private app and isolated DB subnets. Internet gateway,
   one NAT gateway in AZ a. Private route table → NAT. DB route table has no internet route.
2. **Security groups** (reference SGs, not IPs):
   - `ALB-SG`: inbound 443 (or 80 for the first run) from the CloudFront VPC origin (see AWS docs for the exact source).
   - `App-SG`: inbound 3000 from `ALB-SG`.
   - `DB-SG`: inbound 5432 from `App-SG`.
3. **RDS PostgreSQL** (`db.t4g.micro`, single-AZ): isolated subnets, `DB-SG`, initial database name `quickdesk`,
   **Manage master credentials in AWS Secrets Manager** on. Note the endpoint and secret ARN.
4. **S3**: `quickdesk-frontend-<you>` (block public access on) and `quickdesk-artifacts-<you>`.
5. **Agent key**: Secrets Manager → Store a new secret → *Other type of secret* → **Plaintext** tab,
   paste a long random value (for example from `openssl rand -base64 24`), name it `quickdesk/agent-key`.
   Note the secret ARN. Share the key with agents privately, never in chat or Git.
6. **First app build**: run `npm ci --omit=dev` in `app/`, then
   `tar -czf app.tar.gz src db package.json package-lock.json node_modules`, and upload it as
   `quickdesk/app-latest.tar.gz` to the artifacts bucket (console upload is fine).
7. **IAM role for EC2**: `AmazonSSMManagedInstanceCore` + `infra/iam/ec2-app-role-policy.json`
   (replace `ACCOUNT_ID` and bucket name).
8. **Bedrock**: open the Bedrock console in ap-south-1 and confirm Nova 2 Lite is available to your account.
9. **Launch template**: Ubuntu 24.04, `t3.micro`, `App-SG`, the EC2 role, no key pair, user data =
   `infra/user-data.sh` with your values filled in.
10. **Target group**: instances, HTTP 3000, health check `/api/health`.
11. **Internal ALB** in the private app subnets with `ALB-SG`, listener → target group.
12. **Auto Scaling group** `quickdesk-asg`: private app subnets, min 2 / desired 2 / max 4, attach the target group,
    ELB health checks on.
13. **CloudFront**: origin 1 = S3 bucket with OAC (default behavior). Create a **VPC origin** for the internal ALB,
    add it as origin 2, behavior `/api/*` with all HTTP methods, cache policy `CachingDisabled`,
    origin request policy `AllViewerExceptHostHeader`. Default root object `index.html`.
14. **CloudWatch**: alarms on ALB `HTTPCode_Target_5XX_Count` and ASG CPU → SNS topic with your email.
15. **Route 53** (optional): alias record → CloudFront distribution.

## CI/CD with GitHub Actions

1. IAM → Identity providers → add OpenID Connect provider `https://token.actions.githubusercontent.com`,
   audience `sts.amazonaws.com`.
2. Create role `quickdesk-github-deploy` with trust policy `infra/iam/github-oidc-trust-policy.json`
   (set your GitHub owner/repo) and permissions `infra/iam/github-deploy-policy.json`.
3. GitHub repo → Settings → Secrets and variables → Actions → **Variables**:

| Variable | Example |
|---|---|
| `AWS_REGION` | `ap-south-1` |
| `AWS_ROLE_ARN` | `arn:aws:iam::111122223333:role/quickdesk-github-deploy` |
| `FRONTEND_BUCKET` | `quickdesk-frontend-you` |
| `CF_DISTRIBUTION_ID` | `E1ABCDEF2GHIJK` |
| `ARTIFACT_BUCKET` | `quickdesk-artifacts-you` |
| `ASG_NAME` | `quickdesk-asg` |

4. Push to `main`. The workflow runs tests, syncs the frontend and invalidates CloudFront, uploads the API build,
   then runs an ASG instance refresh (one instance at a time, so no downtime).
   Pull requests only run the tests.

## Break & fix exercises

| Break | What you see | Fix |
|---|---|---|
| Remove the `DB-SG` rule from `App-SG` | `/api/health/db` returns 503, tickets fail | Add the rule back |
| Terminate one EC2 instance | ALB keeps serving; ASG launches a replacement | Nothing: watch the ASG activity |
| Change the target group health check path to `/health` | Targets go unhealthy, CloudFront returns 502/503 | Path `/api/health` |
| Give the EC2 role only the inference-profile ARN | Tickets saved with `ai_status=failed`, `AccessDeniedException` in logs | Add the foundation-model ARN too |
| Open the dashboard without the agent key | Tickets stay hidden, API returns 401 | Enter the key from Secrets Manager |
| Rotate the RDS secret | App reconnects with the new password (see logs) | Nothing: `db.js` retries once |

App logs on an instance: `aws ssm start-session --target <instance-id>`, then `journalctl -u quickdesk -f`.

## Clean up (same day)

Delete in this order: CloudFront distribution and VPC origin → ASG → ALB and target group → RDS (skip final snapshot
for the lab) → NAT gateway and its Elastic IP → VPC → S3 buckets → IAM roles. NAT, ALB and RDS bill per hour.
