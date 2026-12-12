// 双语办理交接的复核范围、领取与材料版本记录。
//
// 一条交班回执（按「交班编号」识别）可以授予两位复核人不同的复核范围：
//   - zh        仅中文核对：打开交班材料时只取中文分包，绝不请求英文分包。
//   - bilingual 双语发布：可以取中文与英文分包，并按实际取到的材料登记版本。
//
// 资格按交班编号归属，同一编号内双语资格保持唯一。领取记录绑定到具体的
// 授予记录（grantId + grantVersion 快照）：授予被撤回，或同一编号的双语资格
// 被转交给另一位时，旧领取（包括撤回时仍在等英文响应、之后才把英文取回来的
// 那一次）都不再计入当前资格。已办完的历史内容仍按原版本保留，供前任回查。

const STORAGE_KEY = 'bundle-audit-desk:handover-scopes-v1'

export const SCOPE_LABELS = { zh: '仅中文核对', bilingual: '双语发布' }

export function scopeLabel(scope) {
  return SCOPE_LABELS[scope] ?? String(scope ?? '')
}

function emptyLedger() {
  return { grants: [], claims: [] }
}

export function readLedger() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (!parsed || typeof parsed !== 'object') return emptyLedger()
    return {
      grants: Array.isArray(parsed.grants) ? parsed.grants : [],
      claims: Array.isArray(parsed.claims) ? parsed.claims : [],
    }
  } catch {
    return emptyLedger()
  }
}

function writeLedger(ledger) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ledger))
}

function nowIso() {
  return new Date().toISOString()
}

export function normalizeRegistration(value) {
  return String(value ?? '').trim().toUpperCase()
}

/** 交班回执上展示、分派时使用的编号。旧回执没有编号时按回执 id 派生一个稳定编号。 */
export function receiptNumber(receipt) {
  if (!receipt) return ''
  if (receipt.registration) return normalizeRegistration(receipt.registration)
  return `HO-${String(receipt.id ?? '').slice(0, 8).toUpperCase()}`
}

// ===== 授予记录 =====

export function grantsForRegistration(registration) {
  const number = normalizeRegistration(registration)
  return readLedger().grants
    .filter((grant) => normalizeRegistration(grant.registration) === number)
    .sort((a, b) => (Number(a.version) || 0) - (Number(b.version) || 0))
}

export function grantsForReceipt(receipt) {
  return grantsForRegistration(receiptNumber(receipt))
}

export function findGrant(grantId) {
  return readLedger().grants.find((grant) => grant.id === grantId) ?? null
}

export function activeGrantsForRegistration(registration) {
  return grantsForRegistration(registration).filter((grant) => grant.status === 'active')
}

export function activeBilingualGrant(registration) {
  return activeGrantsForRegistration(registration).find((grant) => grant.scope === 'bilingual') ?? null
}

function invalidateLoadingClaims(ledger, grantIds, reason, at) {
  const touched = []
  for (const claim of ledger.claims) {
    if (claim.status === 'loading' && grantIds.includes(claim.grantId)) {
      claim.status = 'invalid'
      claim.invalidReason = reason
      claim.invalidatedAt = at
      touched.push(claim)
    }
  }
  return touched
}

/**
 * 按交班回执授予复核范围。双语资格在同一编号内保持唯一：把双语资格授予
 * 另一位复核人时，原持有人的双语资格同时撤回，原领取立即失效。
 */
export function grantScope({ receiptId, registration, reviewer, scope }) {
  const name = String(reviewer ?? '').trim()
  const number = normalizeRegistration(registration)
  if (!receiptId) throw new Error('请选择一笔交班回执')
  if (!number) throw new Error('交班编号不能为空')
  if (!name) throw new Error('复核人不能为空')
  if (!SCOPE_LABELS[scope]) throw new Error('复核范围无效')

  const ledger = readLedger()
  const duplicated = ledger.grants.some((grant) => (
    normalizeRegistration(grant.registration) === number
    && grant.reviewer === name
    && grant.scope === scope
    && grant.status === 'active'
  ))
  if (duplicated) throw new Error('该复核人已持有此复核范围')

  const at = nowIso()
  const version = Math.max(
    0,
    ...ledger.grants
      .filter((grant) => normalizeRegistration(grant.registration) === number)
      .map((grant) => Number(grant.version) || 0),
  ) + 1
  const grant = {
    id: crypto.randomUUID(),
    receiptId,
    registration: number,
    reviewer: name,
    scope,
    version,
    status: 'active',
    grantedAt: at,
    revokedAt: null,
    revokeReason: null,
    supersededBy: null,
  }

  const replaced = []
  let invalidated = []
  if (scope === 'bilingual') {
    for (const other of ledger.grants) {
      if (
        normalizeRegistration(other.registration) === number
        && other.scope === 'bilingual'
        && other.status === 'active'
      ) {
        other.status = 'revoked'
        other.revokedAt = at
        other.revokeReason = 'reassigned'
        other.supersededBy = grant.id
        replaced.push(other)
      }
    }
    if (replaced.length) {
      invalidated = invalidateLoadingClaims(ledger, replaced.map((item) => item.id), 'grant-reassigned', at)
    }
  }

  ledger.grants.push(grant)
  writeLedger(ledger)
  return { grant, replaced, invalidated }
}

/** 撤回某一条复核资格；该资格下尚未完成的领取（包括正在等英文的领取）立即失效。 */
export function revokeGrant(grantId, reason = 'manual') {
  const ledger = readLedger()
  const grant = ledger.grants.find((item) => item.id === grantId)
  if (!grant) throw new Error('没有找到这条复核资格')
  if (grant.status !== 'active') return grant
  const at = nowIso()
  grant.status = 'revoked'
  grant.revokedAt = at
  grant.revokeReason = reason
  invalidateLoadingClaims(ledger, [grant.id], 'grant-revoked', at)
  writeLedger(ledger)
  return grant
}

// ===== 领取记录 =====

export function claimsForRegistration(registration) {
  const number = normalizeRegistration(registration)
  return readLedger().claims
    .filter((claim) => normalizeRegistration(claim.registration) === number)
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
}

export function claimsForGrant(grantId) {
  return readLedger().claims
    .filter((claim) => claim.grantId === grantId)
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
}

export function findClaim(claimId) {
  return readLedger().claims.find((claim) => claim.id === claimId) ?? null
}

export function latestClaimForGrant(grantId) {
  return claimsForGrant(grantId).at(-1) ?? null
}

/**
 * 某条授予当前真正有效的领取记录。旧授予、旧版本的领取永远不会被当成当前资格。
 * 双语发布资格只有在实际取到英文分包后，才算完成双语发布。
 */
export function currentClaimForGrant(grantId) {
  const grant = findGrant(grantId)
  if (!grant) return null
  return claimsForGrant(grantId)
    .filter((claim) => (
      claim.grantVersion === grant.version
      && claim.status === 'completed'
      && claim.scope === grant.scope
      && Boolean(claim.materials?.zh)
      && (claim.scope !== 'bilingual' || Boolean(claim.materials?.en))
    ))
    .at(-1) ?? null
}

export function isCurrentClaim(claim) {
  if (!claim) return false
  const grant = findGrant(claim.grantId)
  return Boolean(
    grant
    && grant.status === 'active'
    && claim.grantVersion === grant.version
    && claim.status === 'completed'
    && claim.scope === grant.scope,
  )
}

function updateClaim(claimId, patch) {
  const ledger = readLedger()
  const index = ledger.claims.findIndex((claim) => claim.id === claimId)
  if (index < 0) return null
  const current = ledger.claims[index]
  // 已失效的领取不能被后到的响应复活成有效领取。
  if (current.status !== 'loading' && patch.status === 'completed') return current
  ledger.claims[index] = { ...current, ...patch }
  writeLedger(ledger)
  return ledger.claims[index]
}

function markClaimInvalid(claimId, reason, extra = {}) {
  const ledger = readLedger()
  const claim = ledger.claims.find((item) => item.id === claimId)
  if (!claim) return null
  if (claim.status !== 'loading') return claim
  claim.status = 'invalid'
  claim.invalidReason = reason
  claim.invalidatedAt = nowIso()
  Object.assign(claim, extra)
  writeLedger(ledger)
  return claim
}

/**
 * 开始一次领取：先落一条「等待中」记录，再按当前授予范围取材料。
 * includeEnglish 仅对双语发布资格有效；仅中文核对资格永远不请求英文分包。
 */
export function createClaim(grantId, { includeEnglish = true } = {}) {
  const grant = findGrant(grantId)
  if (!grant || grant.status !== 'active') throw new Error('该复核资格已撤回，不能领取交班材料')

  const ledger = readLedger()
  const at = nowIso()
  // 同一资格下遗留的未完成领取，以新的一次为准。
  for (const claim of ledger.claims) {
    if (claim.grantId === grantId && claim.status === 'loading') {
      claim.status = 'invalid'
      claim.invalidReason = 'superseded'
      claim.invalidatedAt = at
    }
  }
  const requestEnglish = grant.scope === 'bilingual' && Boolean(includeEnglish)
  const claim = {
    id: crypto.randomUUID(),
    grantId: grant.id,
    grantVersion: grant.version,
    receiptId: grant.receiptId,
    registration: grant.registration,
    reviewer: grant.reviewer,
    scope: grant.scope,
    requestEnglish,
    status: 'loading',
    phase: 'zh',
    materials: {},
    rows: [],
    startedAt: at,
    finishedAt: null,
    invalidReason: null,
    lateEnglish: false,
  }
  ledger.claims.push(claim)
  writeLedger(ledger)
  return claim
}

function staleWhileLoading(claim, grant) {
  return !claim
    || claim.status !== 'loading'
    || !grant
    || grant.status !== 'active'
    || grant.version !== claim.grantVersion
}

async function digestText(text) {
  const bytes = new TextEncoder().encode(text)
  try {
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    let hash = 2166136261
    for (const byte of bytes) {
      hash ^= byte
      hash = Math.imul(hash, 16777619)
    }
    return (hash >>> 0).toString(16).padStart(8, '0')
  }
}

async function materialInfo(locale, data) {
  const text = JSON.stringify(data)
  const keys = Object.keys(data)
  const hash = await digestText(text)
  return {
    locale,
    version: `${locale}-${hash.slice(0, 12)}`,
    hash,
    keys,
    count: keys.length,
    bytes: new TextEncoder().encode(text).byteLength,
  }
}

export function invalidReasonLabel(reason) {
  switch (reason) {
    case 'grant-revoked':
    case 'grant-revoked-before-load':
      return '复核资格已经撤回'
    case 'grant-reassigned':
      return '双语资格已经转交给另一位复核人'
    case 'superseded':
      return '本次领取已被同资格的新领取替代'
    case 'en-scope-mismatch':
      return '英文分包与中文分包的材料范围不一致'
    case 'zh-load-failed':
    case 'en-load-failed':
      return '材料分包未能读取'
    default:
      return reason || '领取未完成'
  }
}

/** 第一阶段：取中文分包。仅中文核对资格到此完成；双语资格停在「等待英文资料」。 */
export async function runChinesePhase(claimId) {
  let claim = findClaim(claimId)
  if (!claim) throw new Error('领取记录不存在')
  if (claim.status !== 'loading' || claim.phase !== 'zh') return claim

  let grant = findGrant(claim.grantId)
  if (staleWhileLoading(claim, grant)) {
    return markClaimInvalid(claimId, 'grant-revoked-before-load')
  }

  let chinese
  try {
    chinese = (await import('./handover-zh.json')).default
  } catch {
    return updateClaim(claimId, {
      status: 'failed',
      invalidReason: 'zh-load-failed',
      finishedAt: nowIso(),
    })
  }

  const zhMaterial = await materialInfo('zh', chinese)
  claim = findClaim(claimId)
  grant = findGrant(claim.grantId)

  if (claim?.status === 'invalid') {
    // 中文取回时资格已被撤回：保留实际取到的中文，但不构成有效领取。
    return updateClaim(claimId, { materials: { ...(claim.materials ?? {}), zh: zhMaterial } })
  }
  if (staleWhileLoading(claim, grant)) {
    return markClaimInvalid(claimId, 'grant-revoked', { materials: { zh: zhMaterial } })
  }

  const zhRows = Object.values(chinese)

  if (!claim.requestEnglish) {
    // 仅中文核对（或双语资格只做首开）：这个分支没有英文分包请求。
    claim = findClaim(claimId)
    grant = findGrant(claim.grantId)
    if (staleWhileLoading(claim, grant)) {
      return markClaimInvalid(claimId, 'grant-revoked', {
        materials: { zh: zhMaterial },
        rows: zhRows,
      })
    }
    return updateClaim(claimId, {
      status: 'completed',
      phase: 'zh',
      materials: { zh: zhMaterial },
      rows: zhRows,
      finishedAt: nowIso(),
    })
  }

  // 双语发布：中文已经取到，进入等待英文资料阶段。
  return updateClaim(claimId, { phase: 'en', materials: { zh: zhMaterial } })
}

/**
 * 第二阶段：取英文分包并登记双语材料版本。进入本阶段前，领取必须仍有效；
 * 等待期间资格被撤回或转交后，后到的英文响应只做记录，不纳入本次材料范围。
 */
export async function runEnglishPhase(claimId) {
  let claim = findClaim(claimId)
  if (!claim) throw new Error('领取记录不存在')
  if (claim.status !== 'loading' || claim.phase !== 'en' || !claim.requestEnglish) {
    return claim
  }

  let grant = findGrant(claim.grantId)
  if (staleWhileLoading(claim, grant)) {
    return markClaimInvalid(claimId, 'grant-revoked')
  }

  let english
  try {
    english = (await import('./handover-en.json')).default
  } catch {
    return updateClaim(claimId, {
      status: 'failed',
      phase: 'en',
      invalidReason: 'en-load-failed',
      finishedAt: nowIso(),
    })
  }

  const enMaterial = await materialInfo('en', english)
  claim = findClaim(claimId)
  grant = findGrant(claim.grantId)

  if (claim?.status === 'invalid') {
    // 等待期间资格被撤回/转交：英文响应后到，只做记录，不纳入材料范围。
    return updateClaim(claimId, {
      materials: { ...(claim.materials ?? {}), en: enMaterial },
      lateEnglish: true,
    })
  }
  if (staleWhileLoading(claim, grant)) {
    return markClaimInvalid(claimId, 'grant-revoked', {
      materials: { ...(claim.materials ?? {}), en: enMaterial },
      lateEnglish: true,
    })
  }

  let chinese
  try {
    chinese = (await import('./handover-zh.json')).default
  } catch {
    return updateClaim(claimId, {
      status: 'failed',
      invalidReason: 'zh-load-failed',
      finishedAt: nowIso(),
    })
  }
  const zhKeys = Object.keys(chinese)
  const missing = zhKeys.filter((key) => !Object.hasOwn(english, key))
  if (missing.length) {
    return updateClaim(claimId, {
      status: 'invalid',
      invalidReason: 'en-scope-mismatch',
      materials: { ...(claim.materials ?? {}), en: enMaterial },
      rows: [],
      finishedAt: nowIso(),
    })
  }

  // 最后再核对一次，确保没有在读取英文/计算摘要期间被撤回。
  claim = findClaim(claimId)
  grant = findGrant(claim.grantId)
  if (staleWhileLoading(claim, grant)) {
    return markClaimInvalid(claimId, 'grant-revoked', {
      materials: { ...(claim.materials ?? {}), en: enMaterial },
      lateEnglish: true,
    })
  }

  const rows = zhKeys.map((key) => `${chinese[key]} / ${english[key]}`)
  return updateClaim(claimId, {
    status: 'completed',
    phase: 'done',
    materials: { ...(claim.materials ?? {}), en: enMaterial },
    rows,
    finishedAt: nowIso(),
  })
}

// ===== 展示与核对辅助 =====

export function claimStatusLabel(claim) {
  if (!claim) return '未领取'
  switch (claim.status) {
    case 'loading':
      return claim.phase === 'en' ? '等待英文资料' : '正在读取中文'
    case 'completed':
      return claim.scope === 'bilingual' && !claim.materials?.en ? '仅取到中文' : '已领取'
    case 'invalid':
      return '已失效'
    case 'failed':
      return '读取失败'
    default:
      return String(claim.status)
  }
}

export function materialSummary(claim, { adoptedOnly = false } = {}) {
  const materials = claim?.materials
  if (!materials) return '—'
  const parts = []
  if (materials.zh) parts.push(`中文 ${materials.zh.version}（${materials.zh.count} 条）`)
  if (materials.en) {
    const late = claim.lateEnglish && claim.status !== 'completed'
    if (!(adoptedOnly && late)) {
      parts.push(`英文 ${materials.en.version}（${materials.en.count} 条）${late ? '，撤回后返回未采用' : ''}`)
    }
  }
  if (!parts.length) return '—'
  return parts.join(' · ')
}

export function materialScopeText(claim) {
  const materials = claim?.materials
  if (!materials) return '—'
  const parts = []
  if (materials.zh) parts.push(`中文范围 ${materials.zh.keys.join('、')}`)
  if (materials.en) parts.push(`英文范围 ${materials.en.keys.join('、')}`)
  return parts.length ? parts.join('；') : '—'
}

/** 从签发回执就能核对的当前资格与材料版本。 */
export function qualificationSummaryForRegistration(registration) {
  const number = normalizeRegistration(registration)
  const grants = grantsForRegistration(number)
  const bilingualGrants = grants.filter((grant) => grant.scope === 'bilingual')
  const bilingual = [...bilingualGrants].reverse().find((grant) => grant.status === 'active') ?? null
  const chineseHolders = grants
    .filter((grant) => grant.scope === 'zh' && grant.status === 'active')
    .map((grant) => grant.reviewer)

  if (!bilingual) {
    const wasRevoked = bilingualGrants.filter((grant) => grant.status === 'revoked').at(-1)
    return {
      text: wasRevoked
        ? `当前双语资格：未授予（原 ${wasRevoked.reviewer} 已撤回）`
        : '当前双语资格：未授予',
      chineseText: chineseHolders.length ? `仅中文核对：${chineseHolders.join('、')}` : '仅中文核对：无',
      grant: null,
      claim: null,
      wasRevoked,
    }
  }

  const current = currentClaimForGrant(bilingual.id)
  const latest = latestClaimForGrant(bilingual.id)
  let text
  if (current) {
    text = `当前双语资格：${bilingual.reviewer} · 第 ${bilingual.version} 版 · ${materialSummary(current)}`
  } else if (latest?.status === 'loading') {
    text = `当前双语资格：${bilingual.reviewer} · 第 ${bilingual.version} 版 · ${claimStatusLabel(latest)}`
  } else if (latest?.status === 'invalid' || latest?.status === 'failed') {
    text = `当前双语资格：${bilingual.reviewer} · 第 ${bilingual.version} 版 · 尚未有效领取（上次${claimStatusLabel(latest)}）`
  } else {
    text = `当前双语资格：${bilingual.reviewer} · 第 ${bilingual.version} 版 · 尚未领取`
  }
  return {
    text,
    chineseText: chineseHolders.length ? `仅中文核对：${chineseHolders.join('、')}` : '仅中文核对：无',
    grant: bilingual,
    grantId: bilingual.id,
    claim: current,
    latest,
  }
}

export function qualificationSummary(receipt) {
  return qualificationSummaryForRegistration(receiptNumber(receipt))
}

/** 一份回执里记录的、签发当次实际采用的材料快照。 */
export function claimSnapshot(claim) {
  if (!claim) return null
  return {
    registration: normalizeRegistration(claim.registration),
    grantId: claim.grantId,
    grantVersion: claim.grantVersion,
    reviewer: claim.reviewer,
    scope: claim.scope,
    claimId: claim.id,
    materials: {
      zh: claim.materials?.zh?.version ?? null,
      en: claim.materials?.en?.version ?? null,
    },
    materialScope: {
      zh: claim.materials?.zh?.keys ?? [],
      en: claim.materials?.en?.keys ?? [],
    },
  }
}

/** 某编号下已办完、可作为签发依据的领取（新到旧）。 */
export function completedClaimsForRegistration(registration) {
  return claimsForRegistration(registration)
    .filter((claim) => claim.status === 'completed')
    .sort((a, b) => String(b.finishedAt ?? b.startedAt).localeCompare(String(a.finishedAt ?? a.startedAt)))
}

/** 回执快照文案：各自取得的版本和材料范围。 */
export function snapshotText(handover) {
  if (!handover) return '该回执没有记录双语领取'
  const parts = [`${handover.reviewer} · ${scopeLabel(handover.scope)}`]
  if (handover.materials?.zh) parts.push(`中文 ${handover.materials.zh}`)
  if (handover.materials?.en) parts.push(`英文 ${handover.materials.en}`)
  else if (handover.scope === 'bilingual') parts.push('英文 未取得')
  if (handover.materialScope?.zh?.length) parts.push(`中文范围 ${handover.materialScope.zh.join('、')}`)
  if (handover.materialScope?.en?.length) parts.push(`英文范围 ${handover.materialScope.en.join('、')}`)
  return parts.join(' · ')
}

/**
 * 核对一份已下载的回执是否仍代表当前的 bilingual 资格。
 * 旧经办下载的回执、另一笔旧回执里的快照都不会因为文件里写着「双语」而冒领。
 */
export function verifyReceiptFile(receipt) {
  if (!receipt || typeof receipt !== 'object') {
    return { current: false, reasons: ['回执内容不是有效对象'], liveText: '', live: null }
  }
  const registration = receiptNumber(receipt)
  const live = qualificationSummaryForRegistration(registration)
  const reasons = []
  const handover = receipt.handover

  if (!handover) {
    reasons.push('该回执没有记录双语领取')
  } else if (handover.scope !== 'bilingual') {
    reasons.push('该回执的领取范围是仅中文核对，不能代表双语发布资格')
  } else {
    if (normalizeRegistration(handover.registration ?? registration) !== registration) {
      reasons.push('回执内的交班编号与资格不一致')
    }
    const grant = findGrant(handover.grantId)
    if (!grant) {
      reasons.push('回执对应的复核资格已不存在')
    } else {
      if (grant.status !== 'active') {
        reasons.push(`回执对应的复核资格已撤回（${grant.reviewer}）`)
      }
      if (grant.version !== handover.grantVersion) {
        reasons.push(`回执快照为第 ${handover.grantVersion} 版，当前已是第 ${grant.version} 版`)
      }
      if (normalizeRegistration(grant.registration) !== registration) {
        reasons.push('回执对应的复核资格不属于该交班编号')
      }
    }
    if (handover.claimId) {
      const claim = findClaim(handover.claimId)
      if (!claim) {
        reasons.push('回执对应的领取记录已不存在')
      } else if (claim.status !== 'completed') {
        reasons.push(`回执对应的领取${claimStatusLabel(claim)}`)
      } else if (!isCurrentClaim(claim)) {
        reasons.push('回执对应的领取不是当前有效的领取')
      } else if (!claim.materials?.en) {
        reasons.push('回执对应的领取没有实际取得英文分包')
      }
    }
    if (!handover.materials?.en) {
      reasons.push('回执快照没有英文材料版本，不能作为双语发布依据')
    }
    if (live.grant && handover.grantId !== live.grant.id) {
      reasons.push(`当前双语资格属于 ${live.grant.reviewer}`)
    }
  }

  return {
    current: reasons.length === 0,
    reasons: reasons.length ? reasons : ['回执对应的资格与领取均仍为当前有效'],
    liveText: live.text,
    live,
  }
}