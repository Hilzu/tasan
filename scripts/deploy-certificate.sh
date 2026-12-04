#!/usr/bin/env bash

set -euo pipefail

outputs=$(mktemp)
trap 'rm -f "$outputs"' EXIT

pnpm exec cdk deploy CertificateStack --exclusively --outputs-file "$outputs" "$@" >&2

node --input-type=module - "$outputs" <<'JS'
import { readFileSync } from "node:fs";

const outputs = JSON.parse(readFileSync(process.argv[2], "utf8"));
const arn = outputs.CertificateStack?.AppCertificateArn;
if (typeof arn !== "string" || !/^arn:aws:acm:us-east-1:\d{12}:certificate\/[a-f0-9-]+$/.test(arn)) {
  throw new Error("CertificateStack did not return an ACM certificate ARN");
}
console.log(arn);
JS
