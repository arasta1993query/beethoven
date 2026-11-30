import path from 'node:path';
import { config } from '../config/env.js';

const FORBIDDEN_SHELL_PATTERNS = [
  /[;&|`$<>]/,
  /\brm\s+-rf\b/i,
  /\bsudo\b/i,
  /\bcurl\b.*\|\s*(sh|bash)/i,
  /\bwget\b.*\|\s*(sh|bash)/i,
  /\bchmod\s+777\b/i,
  /\bgit\s+push\s+.*--force\b/i,
  /\bgit\s+reset\s+--hard\b/i,
];

const SENSITIVE_FILE_PATTERNS = [
  /\.env(\.|$)/i,
  /migrations?\/.*drop/i,
  /auth|oauth|jwt|rbac|security|permission/i,
  /\.github\/workflows\/.*deploy/i,
  /Dockerfile\.prod/i,
];

export function assertAllowedRepoPath(repoPath: string): string {
  const resolved = path.resolve(repoPath);
  const allowed = config.allowedRepoRoots.some((root) => {
    const normalizedRoot = path.resolve(root);
    return resolved === normalizedRoot || resolved.startsWith(normalizedRoot + path.sep);
  });
  if (!allowed) {
    throw new Error(
      `Repository path "${resolved}" is outside ALLOWED_REPO_ROOTS (${config.allowedRepoRoots.join(', ')})`,
    );
  }
  return resolved;
}

export interface ParsedVerificationStep {
  subdir?: string;
  command: string;
}

export interface ParsedVerificationCommand {
  steps: ParsedVerificationStep[];
}

/**
 * Safely parses `&&`-chained verification commands (e.g.
 * `cd backend && dotnet tool restore && dotnet build -warnaserror`) into individual
 * validated steps without invoking a shell or allowing arbitrary shell operators.
 */
function stripQuotedStrings(input: string): string {
  return input.replace(/"[^"]*"|'[^']*'/g, '""');
}

export function parseVerificationCommand(raw: string): {
  valid: boolean;
  parsed?: ParsedVerificationCommand;
  reason?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Empty command' };
  }

  // Split ONLY on `&&` (all other unquoted shell operators remain forbidden)
  const segments = trimmed.split(/\s*&&\s*/).filter(Boolean);
  if (segments.length === 0) {
    return { valid: false, reason: 'Empty command' };
  }

  const steps: ParsedVerificationStep[] = [];
  let currentSubdir: string | undefined;

  for (const seg of segments) {
    const cdMatch = seg.match(/^cd\s+([A-Za-z0-9._/-]+)$/);
    if (cdMatch) {
      const dir = cdMatch[1];
      if (path.isAbsolute(dir) || dir.split('/').includes('..')) {
        return {
          valid: false,
          reason: `Unsafe directory in cd prefix (must be relative without '..'): ${dir}`,
        };
      }
      currentSubdir = currentSubdir ? path.posix.join(currentSubdir, dir) : dir;
      continue;
    }

    // Check unquoted text for shell operators (so --filter "A|B" inside quotes is allowed safely via spawn)
    const unquoted = stripQuotedStrings(seg);
    if (FORBIDDEN_SHELL_PATTERNS[0].test(unquoted)) {
      return {
        valid: false,
        reason: `Command contains forbidden shell operator or unsafe pattern: ${trimmed}`,
      };
    }
    for (const pattern of FORBIDDEN_SHELL_PATTERNS.slice(1)) {
      if (pattern.test(seg)) {
        return {
          valid: false,
          reason: `Command contains forbidden shell operator or unsafe pattern: ${trimmed}`,
        };
      }
    }

    steps.push({ subdir: currentSubdir, command: seg });
  }

  if (steps.length === 0) {
    return { valid: false, reason: `Command has no executable step: ${trimmed}` };
  }

  return { valid: true, parsed: { steps } };
}

export function validateVerificationCommand(
  command: string,
  allowedPrefixes: string[],
): { valid: boolean; reason?: string; parsed?: ParsedVerificationCommand } {
  const parsedRes = parseVerificationCommand(command);
  if (!parsedRes.valid || !parsedRes.parsed) {
    return { valid: false, reason: parsedRes.reason };
  }
  for (const step of parsedRes.parsed.steps) {
    const actual = step.command;
    const hasAllowedPrefix = allowedPrefixes.some((prefix) => {
      const normalized = prefix.trim();
      return actual === normalized || actual.startsWith(prefix);
    });
    if (!hasAllowedPrefix) {
      return {
        valid: false,
        reason: `Command "${actual}" does not match project allowed command prefixes (${allowedPrefixes.join(', ')})`,
      };
    }
  }
  return { valid: true, parsed: parsedRes.parsed };
}

export function validateAllowedFilesScope(
  changedFiles: string[],
  allowedFiles: string[],
): { valid: boolean; violations: string[] } {
  if (!allowedFiles || allowedFiles.length === 0) {
    return { valid: true, violations: [] };
  }
  const violations: string[] = [];
  for (const file of changedFiles) {
    const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '');
    const matched = allowedFiles.some((rule) => {
      const cleanRule = rule.replace(/\\/g, '/').replace(/^\.\//, '');
      if (cleanRule.endsWith('/')) {
        return normalized.startsWith(cleanRule);
      }
      if (cleanRule.endsWith('*')) {
        return normalized.startsWith(cleanRule.slice(0, -1));
      }
      return normalized === cleanRule || normalized.startsWith(cleanRule + '/');
    });
    if (!matched) {
      violations.push(normalized);
    }
  }
  return { valid: violations.length === 0, violations };
}

export function detectSensitiveChanges(changedFiles: string[], gitDiff: string): string[] {
  const reasons: string[] = [];
  for (const file of changedFiles) {
    for (const pattern of SENSITIVE_FILE_PATTERNS) {
      if (pattern.test(file)) {
        reasons.push(`Sensitive file modified: ${file}`);
        break;
      }
    }
  }
  if (/\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i.test(gitDiff)) {
    reasons.push('Destructive SQL DROP statement detected in diff');
  }
  return reasons;
}

export function redactSecrets(input: string): string {
  if (!input) return input;
  let output = input;
  const secrets = [
    config.apiToken,
    config.anthropicApiKey,
    config.openAiApiKey,
    config.telegramBotToken,
    config.dashboardAdminPassword,
  ].filter((s) => s && s.length >= 6);

  for (const secret of secrets) {
    output = output.split(secret).join('[REDACTED]');
  }
  // Generic bearer / sk- token redaction
  output = output.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]');
  output = output.replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, '$1[REDACTED]');
  return output;
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'project';
}
