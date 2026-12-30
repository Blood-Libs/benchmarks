#!/usr/bin/env node
// Deterministic fixture generator for 19-hcl (Blood hcl vs Rust martinohmann/hcl-rs 0.20.4).
// Format: 40 realistic Terraform / HCL2 configuration documents separated by \x1e (ASCII RS), ~105 KiB total.
// Uses only pure integers (within i64) and exact dyadic fractional floats (0.25, 0.5, 0.75, 1.25, 1.5, 2.5, 3.75)
// to guarantee 100% bit-exact AST & IEEE-754 parity across Blood and Rust.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

const REGIONS = ['us-east-1', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-southeast-1', 'sa-east-1'];
const ENVS = ['prod', 'staging', 'dev', 'qa'];
const TIERS = ['web', 'api', 'worker', 'analytics', 'payments'];
const INSTANCES = ['t3.small', 't3.medium', 'm6i.large', 'c6i.xlarge', 'r6g.large'];
const FRACTIONS = ['0.25', '0.5', '0.75', '1.25', '1.5', '2.5', '3.75'];

function makeDoc(i) {
  const region = REGIONS[i % REGIONS.length];
  const env = ENVS[i % ENVS.length];
  const tier = TIERS[i % TIERS.length];
  const inst = INSTANCES[i % INSTANCES.length];
  const scale = FRACTIONS[i % FRACTIONS.length];
  const negDelta = -((i % 17) + 1);
  const portBase = 8000 + (i % 10) * 100;
  const azCount = 2 + (i % 3);
  const enabled = (i % 2 === 0) ? 'true' : 'false';
  const cidrOctet = 10 + (i % 200);
  const kind = i % 4;

  const header = `# Stack ${i} — ${env}/${tier} (${region})
// Deterministic HCL2 benchmark fixture
/* Block comment: Terraform module ${i} */

terraform {
  required_version = ">= 1.6.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.40" }
  }
  backend "s3" {
    bucket  = "tfstate-${env}-${i}"
    key     = "stacks/${tier}/s${i}.tfstate"
    region  = "${region}"
    encrypt = true
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Environment = var.environment, Service = "${tier}-${i}" }
  }
}

variable "region" {
  type    = string
  default = "${region}"
}

variable "environment" {
  type    = string
  default = "${env}"
  validation {
    condition     = contains(["prod", "staging", "dev", "qa"], var.environment)
    error_message = "Invalid environment."
  }
}

variable "weight_factor" {
  type    = number
  default = ${scale}
}
`;

  if (kind === 0) {
    return header + `
locals {
  name_prefix    = "\${var.environment}-${tier}-${i}"
  is_prod        = var.environment == "prod"
  effective_min  = local.is_prod ? ${azCount} * 2 : ${azCount} + 1
  effective_max  = (local.effective_min + 4) * 2 - 1
  ratio_check    = var.weight_factor >= 0.5 && !local.is_prod || ${enabled}
  signed_offset  = ${negDelta}
  negated_var    = -local.effective_min
  empty_override = null
  first_cidr     = local.cidrs[0]
  legacy_cidr    = local.cidrs.0
  all_subnet_ids = aws_subnet.private[*].id
  attr_splat_ids = aws_subnet.private.*.arn
  cidrs          = ["10.${cidrOctet}.1.0/24", "10.${cidrOctet}.2.0/24"]
  upper_cidrs    = [for idx, c in local.cidrs : upper(c) if idx < ${azCount} && c != ""]
  tag_map = {
    for k, v in {
      team         = "${tier}"
      "cost-id"    = "cc-${1000 + i}"
      "stack:id"   : "stk-${i}"
      (var.region) = "${env}-${i}"
    } : lower(k) => trimspace(v) if v != null
  }
}

resource "aws_vpc" "main" {
  cidr_block           = "10.${cidrOctet}.0.0/16"
  enable_dns_hostnames = true
  tags                 = merge(local.tag_map, { Name = "\${local.name_prefix}-vpc" })
}

resource "aws_subnet" "private" {
  count             = ${azCount}
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(aws_vpc.main.cidr_block, 8, count.index + 1)
  availability_zone = "\${var.region}\${element(["a", "b", "c"], count.index)}"
}

output "vpc_id" {
  value       = aws_vpc.main.id
  description = "VPC id for stack ${i}"
}
`;
  }

  if (kind === 1) {
    return header + `
locals {
  name_prefix   = "\${var.environment}-${tier}-${i}"
  port_list     = [80, 443, ${portBase}, ${portBase + 1}]
  grouped_ports = { for p in local.port_list : (p >= 1024 ? "app" : "sys") => p... if p > 0 }
  merged_args   = coalesce(local.port_list...)
  status_banner = "%{ if ${enabled} }monitored-\${local.name_prefix}%{ else }basic-\${local.name_prefix}%{ endif }"
  bootstrap = <<-SCRIPT
    #!/bin/sh
    set -eu
    export STACK="\${local.name_prefix}"
    %{ for p in local.port_list ~}
    echo "port \${p}"
    %{ endfor ~}
  SCRIPT
}

data "aws_ami" "linux_${i}" {
  most_recent = true
  owners      = ["amazon"]
  filter {
    name   = "name"
    values = ["al2023-ami-*-x86_64"]
  }
}

resource "aws_security_group" "service" {
  name   = "\${local.name_prefix}-sg"
  vpc_id = "vpc-${i}"

  dynamic "ingress" {
    for_each = local.port_list
    content {
      from_port   = ingress.value
      to_port     = ingress.value
      protocol    = "tcp"
      cidr_blocks = ["10.${cidrOctet}.0.0/16"]
    }
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  lifecycle {
    create_before_destroy = true
  }

  timeouts { create = "10m" }
}

output "banner" {
  value     = local.status_banner
  sensitive = false
}
`;
  }

  if (kind === 2) {
    return header + `
locals {
  name_prefix = "\${var.environment}-${tier}-${i}"
  parsed_arn  = provider::aws::arn_parse(data.aws_caller_identity.current.arn)
  iam_policy  = <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::\${local.name_prefix}/*"
    }
  ]
}
EOF
}

data "aws_caller_identity" "current" {}

resource "aws_launch_template" "app" {
  name_prefix   = "\${local.name_prefix}-"
  instance_type = "${inst}"

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size           = ${20 + (i % 6) * 10}
      volume_type           = "gp3"
      encrypted             = true
      delete_on_termination = true
    }
  }
}

check health_check_${i} "endpoint" {
  assert {
    condition     = var.weight_factor > 0.125 && var.weight_factor <= 4.5
    error_message = "Weight out of bounds for stack ${i}."
  }
}

output "policy" {
  value = local.iam_policy
}
`;
  }

  return header + `
locals {
  name_prefix     = "\${var.environment}-${tier}-${i}"
  is_prod         = var.environment == "prod"
  alarm_threshold = var.weight_factor * 100 / 4 + (${i} % 7) - ${i % 3}
  retention_days  = local.is_prod ? 90 : 14
  active_regions  = [for r in ["us-east-1", "eu-west-1", "sa-east-1"] : r if r != var.region]
  region_weights  = { for idx, r in local.active_regions : r => (idx + 1) * var.weight_factor }
  fallback_tag    = null
}

module "observability_${i}" {
  source           = "./modules/observability"
  cluster_name     = local.name_prefix
  retention_days   = local.retention_days
  alarm_threshold  = local.alarm_threshold
  enable_dashboard = ${enabled} && (local.retention_days >= 14)
  regions          = local.active_regions
}

resource "aws_cloudwatch_metric_alarm" "latency" {
  alarm_name          = "\${local.name_prefix}-p99"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = ${2 + (i % 3)}
  metric_name         = "TargetResponseTime"
  namespace           = "AWS/ApplicationELB"
  period              = 60
  statistic           = "Average"
  threshold           = local.alarm_threshold
  treat_missing_data  = "notBreaching"
}

output "summary" {
  value = {
    prefix  = local.name_prefix
    weights = local.region_weights
    alarm   = aws_cloudwatch_metric_alarm.latency.arn
  }
}
`;
}

const docs = [];
for (let i = 0; i < 40; i++) {
  docs.push(makeDoc(i));
}

const payload = Buffer.from(docs.join('\x1e'), 'utf8');
const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(`wrote ${outPath} (${payload.length} bytes, ${docs.length} HCL2 documents)`);
