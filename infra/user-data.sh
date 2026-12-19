#!/bin/bash
# QuickDesk EC2 user data (Ubuntu 24.04 LTS AMI).
# Paste this into the launch template: Advanced details -> User data.
# It installs Node.js 22, downloads the latest app build from S3 and runs it as a systemd service.
set -euxo pipefail

# ======== EDIT THESE VALUES ========
REGION="ap-south-1"
ARTIFACT_BUCKET="quickdesk-artifacts-CHANGE-ME"          # bucket the pipeline uploads app builds to
DB_HOST="quickdesk-db.xxxxxxxx.ap-south-1.rds.amazonaws.com"
DB_NAME="quickdesk"
DB_SECRET_ARN="arn:aws:secretsmanager:ap-south-1:111122223333:secret:rds!db-xxxxxxxx"
AGENT_KEY_SECRET_ARN="arn:aws:secretsmanager:ap-south-1:111122223333:secret:quickdesk/agent-key-xxxxxx"
BEDROCK_MODEL_ID="global.amazon.nova-2-lite-v1:0"
# ===================================

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl

# Node.js 22 LTS from NodeSource
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# AWS CLI (to download the build). Ubuntu AMIs ship snapd and the SSM agent.
snap install aws-cli --classic
AWS=/snap/bin/aws

# App user and folders
id quickdesk >/dev/null 2>&1 || useradd --system --home /opt/quickdesk --shell /usr/sbin/nologin quickdesk
mkdir -p /opt/quickdesk/app

# RDS CA bundle, so the app verifies the database TLS certificate
curl -fsSL -o /opt/quickdesk/rds-ca.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

# Latest app build (uploaded by GitHub Actions)
$AWS s3 cp "s3://${ARTIFACT_BUCKET}/quickdesk/app-latest.tar.gz" /tmp/app.tar.gz --region "$REGION"
tar -xzf /tmp/app.tar.gz -C /opt/quickdesk/app
rm -f /tmp/app.tar.gz

# Instance identity via IMDSv2 (shown in the x-served-by response header)
TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
INSTANCE_ID=$(curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
AZ=$(curl -fsS -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/placement/availability-zone)

cat > /etc/quickdesk.env <<EOF
NODE_ENV=production
PORT=3000
AWS_REGION=${REGION}
DB_HOST=${DB_HOST}
DB_NAME=${DB_NAME}
DB_SECRET_ARN=${DB_SECRET_ARN}
DB_CA_PATH=/opt/quickdesk/rds-ca.pem
AGENT_KEY_SECRET_ARN=${AGENT_KEY_SECRET_ARN}
BEDROCK_MODEL_ID=${BEDROCK_MODEL_ID}
INSTANCE_ID=${INSTANCE_ID}
AZ=${AZ}
EOF
chmod 640 /etc/quickdesk.env
chown root:quickdesk /etc/quickdesk.env
chown -R quickdesk:quickdesk /opt/quickdesk

cat > /etc/systemd/system/quickdesk.service <<'EOF'
[Unit]
Description=QuickDesk API
After=network-online.target
Wants=network-online.target

[Service]
User=quickdesk
WorkingDirectory=/opt/quickdesk/app
EnvironmentFile=/etc/quickdesk.env
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now quickdesk

# Wait until the app answers locally, so a broken build fails visibly in the logs
for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3000/api/health && exit 0
  sleep 2
done
echo "QuickDesk did not become healthy" >&2
journalctl -u quickdesk --no-pager -n 50 >&2
exit 1
