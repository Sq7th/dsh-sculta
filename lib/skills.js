/**
 * Registers the bundled quick-call skills with the DSH skill registry.
 * Skills are Markdown files under `<package>/skills/<name>/SKILL.md` with YAML
 * frontmatter (`name`, `description`, optional `whenToUse`).
 * @module dsh-sculta/skills
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { packageRoot } from './deploy.js'

/**
 * Parse a SKILL.md file with simple single-line YAML frontmatter.
 * @param {string} raw file contents
 * @returns {{ meta: Record<string, string>, content: string }}
 */
export function parseSkillMarkdown(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)
  if (!match) return { meta: {}, content: raw.trim() }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let value = line.slice(idx + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1).replace(/\\"/g, '"')
    }
    meta[key] = value
  }
  return { meta, content: raw.slice(match[0].length).trim() }
}

/**
 * Load all bundled skills from disk.
 * @param {string} [skillsRoot] defaults to the package's skills directory
 */
export function loadBundledSkills(skillsRoot = path.join(packageRoot(), 'skills')) {
  if (!existsSync(skillsRoot)) return []
  const skills = []
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(skillsRoot, entry.name)
    const file = path.join(dir, 'SKILL.md')
    if (!existsSync(file)) continue
    const raw = readFileSync(file, 'utf8')
    const { meta, content } = parseSkillMarkdown(raw)
    const name = meta.name || entry.name
    const description = meta.description || `Sculta skill ${name}`
    skills.push({
      name,
      description,
      whenToUse: meta.whenToUse || undefined,
      content,
      path: file,
      resourceBase: { kind: 'directory', path: dir },
      source: 'bundled',
      metadata: meta,
    })
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Register all bundled skills on a context carrying `skills`.
 * @param {import('@deepseek-ai/cordis').Context} ctx context with `skills`
 * @param {{ log?: (message: string, level?: string) => void }} [runtime]
 */
export function registerSkills(ctx, runtime) {
  if (!ctx.skills || typeof ctx.skills.register !== 'function') return 0
  const skills = loadBundledSkills()
  for (const skill of skills) {
    ctx.skills.register({
      name: skill.name,
      description: skill.description,
      ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
      content: skill.content,
      path: skill.path,
      resourceBase: skill.resourceBase,
      source: skill.source,
      metadata: skill.metadata,
    })
  }
  runtime?.log?.(`registered ${skills.length} Sculta skills: ${skills.map((s) => s.name).join(', ')}`)
  return skills.length
}
