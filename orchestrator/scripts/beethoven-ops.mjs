#!/usr/bin/env node
/**
 * beethoven-ops — Zero-Secret Broker CLI for Beethoven agents.
 *
 * Agents NEVER see raw SSH private keys or project secrets.
 * This CLI talks strictly to the local Beethoven Orchestrator broker endpoint
 * using a short-lived, task-scoped bearer token (BEETHOVEN_BROKER_TOKEN).
 *
 * Usage:
 *   beethoven-ops targets
 *   beethoven-ops ssh <target> "<command>"
 */

const brokerUrl = (process.env.BEETHOVEN_BROKER_URL || 'http://127.0.0.1:4710').replace(/\/+$/, '');
const brokerToken = process.env.BEETHOVEN_BROKER_TOKEN || '';

if (!brokerToken) {
  console.error('Error: BEETHOVEN_BROKER_TOKEN is not set. This CLI can only run inside a Beethoven task.');
  process.exit(2);
}

const [subcmd, ...rest] = process.argv.slice(2);

async function main() {
  if (subcmd === 'targets') {
    const res = await fetch(`${brokerUrl}/api/broker/targets`, {
      headers: { Authorization: `Bearer ${brokerToken}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error(data.error || `Broker error (${res.status})`);
      process.exit(1);
    }
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (subcmd === 'ssh') {
    const target = rest[0];
    const command = rest.slice(1).join(' ').trim();
    if (!target || !command) {
      console.error('Usage: beethoven-ops ssh <target> "<command>"');
      process.exit(2);
    }
    const res = await fetch(`${brokerUrl}/api/broker/exec`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${brokerToken}`,
      },
      body: JSON.stringify({ target, command }),
    });
    const data = await res.json().catch(() => ({}));
    if (data.stdout) process.stdout.write(data.stdout);
    if (data.stderr) process.stderr.write(data.stderr);
    if (!res.ok || !data.ok) {
      if (data.error) console.error(`[beethoven-ops] ${data.policyDecision || 'error'}: ${data.error}`);
      process.exit(typeof data.exitCode === 'number' && data.exitCode !== 0 ? data.exitCode : 1);
    }
    return;
  }

  console.error('Usage:\n  beethoven-ops targets\n  beethoven-ops ssh <target> "<command>"');
  process.exit(2);
}

main().catch((err) => {
  console.error(`[beethoven-ops] ${err?.message || err}`);
  process.exit(1);
});
