# Phase 2 · Build QuickDesk on AWS (console checklist)

Region for everything: **Asia Pacific (Mumbai) `ap-south-1`**. Pick it in the top-right of the console before each step.

**Before you start**
- [ ] Do the whole build in one day. NAT gateway, ALB and RDS cost money every hour. Delete everything at the end
      (see "Clean up" in the README).
- [ ] Set a billing alarm: Billing → Budgets → Create budget → Zero spend or a small monthly budget.
- [ ] On your laptop: Node.js 22 and Git installed, and this repo cloned.
- [ ] Keep a notepad open. You will copy IDs and ARNs from one step into later steps.
      The **Write down** lines say what to save.

---

## Step 1 · VPC

VPC → **Create VPC** → choose **VPC and more**.

- Name: `quickdesk`, IPv4 CIDR `10.0.0.0/16`
- Availability Zones: **2**
- Public subnets: **2**, private subnets: **4** (2 for the app, 2 for the database)
- NAT gateways: **In 1 AZ**
- VPC endpoints: **None**

Then rename the private subnets so you can tell them apart:
`app-a`, `app-b` (the first two) and `db-a`, `db-b` (the other two).

Make the DB subnets **isolated** (no internet route):
- Route tables → Create route table `quickdesk-db-rt` in the quickdesk VPC (no routes added).
- Subnet associations → associate `db-a` and `db-b`.

✅ **Check:** `quickdesk-db-rt` has only the `local` route. The app subnets' route table has `0.0.0.0/0 → nat-…`.

**Write down:** VPC ID, the 2 public, 2 app and 2 db subnet IDs.

## Step 2 · Security groups

EC2 → Security Groups → Create, all in the quickdesk VPC:

| Name | Inbound rule |
|---|---|
| `ALB-SG` | **none for now** (you add one in step 13) |
| `App-SG` | Custom TCP **3000**, source = `ALB-SG` |
| `DB-SG` | PostgreSQL **5432**, source = `App-SG` |

Leave outbound as "All traffic".

✅ **Check:** the sources are **security groups** (sg-…), not IP ranges. Nothing is open to `0.0.0.0/0`.

## Step 3 · RDS PostgreSQL

1. RDS → Subnet groups → Create `quickdesk-db-subnets` with `db-a` and `db-b`.
2. RDS → Create database:
   - Standard create, **PostgreSQL**, template **Free tier** (or Dev/Test)
   - DB identifier `quickdesk-db`, master username `postgres`
   - **Credentials management: Managed in AWS Secrets Manager** ← important
   - Instance `db.t4g.micro`, storage 20 GB, **Single-AZ**
   - VPC `quickdesk`, subnet group `quickdesk-db-subnets`, **Public access: No**, security group **`DB-SG` only**
     (remove `default`)
   - Additional configuration → **Initial database name: `quickdesk`**
3. Wait about 10 minutes for the status to show **Available**.

✅ **Check:** Connectivity tab shows Publicly accessible = **No**, and the security group is `DB-SG`.

**Write down:** the **Endpoint** and the **secret ARN** (Configuration tab → Master credentials ARN, starts with `…secret:rds!db-`).

## Step 4 · S3 buckets

Create two buckets (names must be unique worldwide, so add your name):
- `quickdesk-frontend-<you>`
- `quickdesk-artifacts-<you>`

Keep **Block all public access ON** for both.

✅ **Check:** both buckets show "Bucket and objects not public".

## Step 5 · Agent key secret

1. On your laptop, make a random key: `openssl rand -base64 24`
   (or use any password generator, at least 24 characters).
2. Secrets Manager → Store a new secret → **Other type of secret** → **Plaintext** tab.
   Delete the `{}` and paste only the key.
3. Secret name: `quickdesk/agent-key`.

✅ **Check:** "Retrieve secret value" shows only your key, not JSON.

**Write down:** the secret ARN. Keep the key itself in a password manager. Never put it in Git, chat or screenshots.

## Step 6 · First app build

On your laptop, in the repo:

```bash
cd app
npm ci --omit=dev
tar -czf app.tar.gz src db package.json package-lock.json node_modules
```

Upload `app.tar.gz` to `quickdesk-artifacts-<you>` as **`quickdesk/app-latest.tar.gz`**: create the folder
`quickdesk`, then upload the file and rename it.

Also upload the **contents** of the `frontend/` folder (`index.html`, `app.js`, `style.css`) to the root of
`quickdesk-frontend-<you>`.

✅ **Check:** you can see `s3://quickdesk-artifacts-<you>/quickdesk/app-latest.tar.gz` and
`s3://quickdesk-frontend-<you>/index.html`.

## Step 7 · IAM role for EC2

1. Open `infra/iam/ec2-app-role-policy.json` and replace `ACCOUNT_ID` (your 12-digit account ID, top-right
   menu) and `quickdesk-artifacts-CHANGE-ME`.
2. IAM → Policies → Create policy → JSON → paste it → name `quickdesk-ec2-app`.
3. IAM → Roles → Create role → **AWS service → EC2** → attach `AmazonSSMManagedInstanceCore` and
   `quickdesk-ec2-app` → name `quickdesk-ec2-role`.

✅ **Check:** the role has exactly those 2 policies.

## Step 8 · Bedrock

Bedrock console (ap-south-1) → **Model catalog** → search **Nova 2 Lite**. Open it and make sure it is available
to your account. If it asks you to request or enable access, do that.

✅ **Check:** in the **Chat / Text playground**, pick Nova 2 Lite, send "hello" and get a reply.

## Step 9 · Launch template

1. Copy `infra/user-data.sh` and fill in the **EDIT THESE VALUES** block: artifacts bucket, RDS endpoint,
   RDS secret ARN and agent key secret ARN.
2. EC2 → Launch templates → Create `quickdesk-lt`:
   - AMI: **Ubuntu Server 24.04 LTS** (x86_64), instance type `t3.micro`
   - Key pair: **Don't include** (you log in with Session Manager instead of SSH)
   - Network settings: don't pick a subnet; security group **`App-SG`**
   - Advanced details → IAM instance profile **`quickdesk-ec2-role`**, Metadata version **V2 only**
   - User data: paste your edited script

✅ **Check:** read the user data box again. No `CHANGE-ME` or `xxxxxxxx` is left.

## Step 10 · Target group

EC2 → Target groups → Create:
- Type **Instances**, name `quickdesk-tg`, protocol **HTTP**, port **3000**, VPC `quickdesk`
- Health check path **`/api/health`**
- Don't register any targets (the ASG adds them)

## Step 11 · Internal load balancer

EC2 → Load balancers → Create **Application Load Balancer**:
- Name `quickdesk-alb`, scheme **Internal**
- VPC `quickdesk`, subnets **`app-a` and `app-b`**
- Security group **`ALB-SG` only**
- Listener **HTTP 80** → forward to `quickdesk-tg`

✅ **Check:** the scheme says **Internal** (it has no public address).

## Step 12 · Auto Scaling group

EC2 → Auto Scaling groups → Create `quickdesk-asg`:
- Launch template `quickdesk-lt` (Latest)
- VPC `quickdesk`, subnets **`app-a` and `app-b`**
- Attach to existing load balancer → `quickdesk-tg`
- **Turn on Elastic Load Balancing health checks**, grace period 300 seconds
- Desired **2**, min **2**, max **4**

Wait about 5 minutes (user data installs Node and starts the app).

✅ **Check 1:** Target groups → `quickdesk-tg` → Targets: **2 healthy**.

✅ **Check 2:** EC2 → select an instance → Connect → **Session Manager** → run:
```bash
curl -s localhost:3000/api/health
curl -s localhost:3000/api/health/db
```
Both should return `"status":"ok"`. If not: `sudo journalctl -u quickdesk -n 50`.

Unhealthy targets? See **Troubleshooting** at the end.

## Step 13 · CloudFront

1. CloudFront → **VPC origins** → Create → pick `quickdesk-alb`, protocol **HTTP only**, port **80**.
   Wait until it shows **Deployed** (about 10 to 15 minutes).
2. EC2 → Security groups → **`ALB-SG`** → add inbound **HTTP 80**, source = the security group named
   **`CloudFront-VPCOrigins-Service-SG`** (AWS creates it in your VPC when the VPC origin is deployed).
3. CloudFront → Create distribution:
   - Origin: your `quickdesk-frontend-<you>` bucket → **Origin access control** (create a new OAC)
   - Default root object: **`index.html`**
   - WAF: **Do not enable** (to keep costs low for the lab)
   - After it's created, click **Copy policy** on the banner and paste it into the frontend bucket →
     Permissions → Bucket policy.
4. Distribution → Origins → **Create origin** → choose your VPC origin.
5. Behaviors → **Create behavior**:
   - Path pattern **`/api/*`**, origin = VPC origin
   - Viewer protocol **Redirect HTTP to HTTPS**
   - Allowed methods **GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE**
   - Cache policy **CachingDisabled**, origin request policy **AllViewerExceptHostHeader**

Wait until the distribution shows **Deployed**.

✅ **Check (the big one):** open `https://<your-distribution>.cloudfront.net`
- [ ] The page loads.
- [ ] `https://<dist>.cloudfront.net/api/health` returns `{"status":"ok",…}`.
- [ ] Submit a ticket. It says "Ticket #1 created · Billing · High priority" (or similar).
- [ ] Enter the agent key in the dashboard. Your ticket shows, with an AI reply draft.
- [ ] Refresh a few times. "served by" switches between the two instances.

**Write down:** the distribution ID (`E…`).

## Step 14 · CloudWatch alarms

1. SNS → Create topic (Standard) `quickdesk-alerts` → Create subscription → Email → your email →
   **confirm the email**.
2. CloudWatch → Alarms → Create:
   - ApplicationELB → `quickdesk-alb` → **HTTPCode_Target_5XX_Count**, Sum, 5 minutes, ≥ 5 → `quickdesk-alerts`
   - EC2 → By Auto Scaling Group → `quickdesk-asg` → **CPUUtilization**, Average, 5 minutes, ≥ 70 →
     `quickdesk-alerts`

✅ **Check:** both alarms show **OK** (or Insufficient data for the first few minutes).

## Step 15 · Route 53 (optional, skip if you have no domain)

Hosted zone → Create record → alias → CloudFront distribution. You also need an ACM certificate in
**us-east-1** added to the distribution.

---

## Done?

- [ ] All the ✅ checks above passed.
- [ ] You wrote down: frontend bucket, artifacts bucket, distribution ID and ASG name.
      Phase 3 (GitHub Actions) uses these.

## Troubleshooting

| You see | Likely cause |
|---|---|
| Targets unhealthy, `curl localhost:3000` fails | User data failed: Session Manager → `sudo cat /var/log/cloud-init-output.log`. Usually a wrong bucket name or the IAM role is missing |
| `/api/health` ok but `/api/health/db` fails | `DB-SG` doesn't allow `App-SG`, or the wrong secret ARN or endpoint in user data |
| Site loads, `/api/*` gives 502/504 | `ALB-SG` is missing the CloudFront rule (step 13.2), or the `/api/*` behavior points to the wrong origin |
| Site gives AccessDenied | Bucket policy not pasted (step 13.3), or the files are inside a `frontend/` folder instead of at the root |
| Ticket saved but "AI triage failed" | Bedrock access (step 8) or the IAM policy Bedrock ARNs (step 7) |
| Dashboard says "login is unavailable" | The agent key secret ARN is wrong in user data, or not in the IAM policy |
| Dashboard says "Wrong agent key" | Typo, or the secret was saved as JSON instead of plaintext (step 5) |
