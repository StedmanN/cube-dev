#!/usr/bin/env bash
set -euo pipefail

echo "Refusing to load AWS Secrets Manager configuration: this TEST copy is local-only." >&2
echo "See .env.example for the supported DynamoDB Local endpoints." >&2
exit 1
