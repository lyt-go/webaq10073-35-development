import { recipeLabels, recipes } from './recipes.js';
import {
  claimStatusLabel,
  claimSnapshot,
  completedClaimsForRegistration,
  createClaim,
  currentClaimForGrant,
  findClaim,
  findGrant,
  grantsForReceipt,
  grantsForRegistration,
  invalidReasonLabel,
  latestClaimForGrant,
  materialScopeText,
  materialSummary,
  normalizeRegistration,
  qualificationSummary,
  qualificationSummaryForRegistration,
  receiptNumber,
  revokeGrant,
  grantScope,
  runChinesePhase,
  runEnglishPhase,
  scopeLabel,
  snapshotText,
  verifyReceiptFile,
} from './handover.js';

const TRIALS_KEY = 'bundle-audit-desk:chunk-trials';
const RECEIPTS_KEY = 'bundle-audit-desk:chunk-trial-receipts';
const trialForm = document.querySelector('#trial');
const acceptanceForm = document.querySelector('#acceptance');
const runSelect = acceptanceForm.elements.run;
const grantForm = document.querySelector('#grant-form');
const grantReceiptSelect = document.querySelector('#grant-receipt');
const trialGrantSelect = document.querySelector('#trial-grant');
const snapshotClaimSelect = document.querySelector('#snapshot-claim');
const signerSelect = document.querySelector('#signer');
const status = document.querySelector('#trial-status');
const trialResult = document.querySelector('#trial-result');
const acceptanceStatus = document.querySelector('#acceptance-status');
const exportButton = document.querySelector('#export');
const receiptList = document.querySelector('#receipt-list');
const grantStatus = document.querySelector('#grant-status');
const grantList = document.querySelector('#grant-list');
const claimList = document.querySelector('#claim-list');
const verifyForm = document.querySelector('#verify-form');
const verifyStatus = document.querySelector('#verify-status');
const verifyResult = document.querySelector('#verify-result');
let receipt;
let pendingClaim = null;

function readRecords(key) {
  try {
    const records = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

function refreshRuns() {
  const options = readRecords(TRIALS_KEY).map(run => {
    const label = recipeLabels[run.recipe];
    const variant = run.variant === 'detail' ? '完整复核' : '交互首开';
    return new Option(`${label} · ${variant} · ${run.transferBytes} B`, run.id);
  });
  runSelect.replaceChildren(...options);
}

function showRows(rows) {
  const list = document.createElement('ul');
  for (const row of rows) {
    const item = document.createElement('li');
    item.textContent = row;
    list.append(item);
  }
  trialResult.replaceChildren(list);
}

function build(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, handler, className = '') {
  const element = build('button', text, className);
  element.type = 'button';
  element.addEventListener('click', handler);
  return element;
}

function receiptById(id) {
  return readRecords(RECEIPTS_KEY).find(item => item.id === id);
}

function downloadReceipt(item) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(item, null, 2)], {
    type: 'application/json',
  }));
  link.download = `chunk-trial-${item.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** 已签发回执列表：每条直接显示从回执就能核对到的当前双语资格。 */
function renderReceipts() {
  const receipts = readRecords(RECEIPTS_KEY);
  receiptList.replaceChildren(...receipts.map(item => {
    const qualification = qualificationSummary(item);
    const row = build('li');
    row.append(
      build('div', `${receiptNumber(item)} · ${recipeLabels[item.recipe] ?? item.recipe} · ${item.transferBytes} B · ${item.verdict}`),
      build('div', `${qualification.text}；${qualification.chineseText}`, 'qualification-line'),
    );
    if (item.handover) {
      row.append(build('div', `本回执快照：${snapshotText(item.handover)}`, 'muted'));
    }
    const check = verifyReceiptFile(item);
    row.append(build('div', `本回执对当前资格：${check.current ? '有效' : `无效（${check.reasons[0]}）`}`, 'muted'));
    row.append(button('下载这笔回执', () => downloadReceipt(item)));
    return row;
  }));
}

function refreshGrantSelects() {
  const receipts = readRecords(RECEIPTS_KEY);
  const currentGrant = grantReceiptSelect.value;
  grantReceiptSelect.replaceChildren(...receipts.map(item => new Option(
    `${receiptNumber(item)} · ${recipeLabels[item.recipe] ?? item.recipe} · ${item.variant}`,
    item.id,
  )));
  if (receipts.some(item => item.id === currentGrant)) grantReceiptSelect.value = currentGrant;

  const selectedTrialGrant = trialGrantSelect.value;
  const options = [new Option('不指定（仅试测格式）', '')];
  const seen = new Set();
  for (const item of receipts) {
    for (const grant of grantsForReceipt(item)) {
      if (grant.status !== 'active' || seen.has(grant.id)) continue;
      seen.add(grant.id);
      options.push(new Option(
        `${receiptNumber(item)} · ${grant.reviewer} · ${scopeLabel(grant.scope)}`,
        grant.id,
      ));
    }
  }
  trialGrantSelect.replaceChildren(...options);
  if (options.some(option => option.value === selectedTrialGrant)) trialGrantSelect.value = selectedTrialGrant;

  refreshSnapshotClaims();
}

/** 签发依据：该编号下已办完的领取，默认选当前双语资格的领取。 */
function refreshSnapshotClaims() {
  const registration = normalizeRegistration(acceptanceForm.elements.registration.value);
  const selected = snapshotClaimSelect.value;
  const signer = signerSelect.value;
  const options = [new Option('当前双语领取', '')];
  const signers = [new Option('按当前双语资格', '')];
  if (registration) {
    for (const claim of completedClaimsForRegistration(registration)) {
      options.push(new Option(
        `${claim.reviewer} · ${scopeLabel(claim.scope)} · 第 ${claim.grantVersion} 版领取 · ${materialSummary(claim)}`,
        claim.id,
      ));
    }
    for (const grant of grantsForRegistration(registration).filter(grant => grant.status === 'active')) {
      signers.push(new Option(`${grant.reviewer} · ${scopeLabel(grant.scope)}`, grant.id));
    }
  }
  snapshotClaimSelect.replaceChildren(...options);
  if (options.some(option => option.value === selected)) snapshotClaimSelect.value = selected;
  signerSelect.replaceChildren(...signers);
  if (signers.some(option => option.value === signer)) signerSelect.value = signer;
}

/** 分派区：列出该交班编号下的复核人、可领取材料与往期领取。 */
function renderGrants() {
  const item = receiptById(grantReceiptSelect.value);
  if (!item) {
    grantList.replaceChildren(build('p', '还没有签发回执，先在上一节签发一笔。'));
    return;
  }
  const number = receiptNumber(item);
  const grants = grantsForReceipt(item);
  const qualification = qualificationSummaryForRegistration(number);
  const blocks = [
    build('p', `${number} · ${qualification.text}`, 'qualification-line'),
    build('p', qualification.chineseText, 'muted'),
  ];

  if (!grants.length) {
    blocks.push(build('p', '该编号尚未授予任何复核范围。'));
  }

  for (const grant of grants) {
    const row = build('div', '', 'grant-row');
    const current = currentClaimForGrant(grant.id);
    const latest = latestClaimForGrant(grant.id);
    const state = grant.status === 'active' ? '有效' : `已撤回${grant.revokeReason === 'reassigned' ? '（已转交）' : ''}`;
    row.append(build('p', `${grant.reviewer} · ${scopeLabel(grant.scope)} · 第 ${grant.version} 版 · ${state}`));

    if (grant.status === 'active') {
      const actions = build('div', '', 'row-actions');
      actions.append(button(grant.scope === 'bilingual' ? '领取双语材料' : '打开中文材料', () => startClaim(grant, true)));
      if (grant.scope === 'bilingual' && !current) {
        actions.append(button('只做交互首开（不取英文）', () => startClaim(grant, false)));
      }
      actions.append(button('撤回该资格', () => {
        try {
          revokeGrant(grant.id, 'manual');
          grantStatus.textContent = `已撤回 ${grant.reviewer} 的${scopeLabel(grant.scope)}资格，未完成的领取已失效`;
        } catch (error) {
          grantStatus.textContent = error.message;
        }
        renderAll();
      }));
      row.append(actions);
    } else {
      const revokedAt = grant.revokedAt ? new Date(grant.revokedAt).toLocaleString() : '';
      row.append(build('p', `撤回时间 ${revokedAt}`, 'muted'));
    }

    if (latest) {
      row.append(build('p', `最近领取：${claimStatusLabel(latest)}${latest.invalidReason ? ` · ${invalidReasonLabel(latest.invalidReason)}` : ''}`, 'muted'));
      if (latest.status === 'completed') {
        row.append(build('p', `本人取得版本：${materialSummary(latest)}`, 'material-line'));
        row.append(build('p', `材料范围：${materialScopeText(latest)}`, 'muted'));
        const list = build('ul');
        for (const text of latest.rows) list.append(build('li', text));
        row.append(list);
      } else if (latest.materials?.zh) {
        row.append(build('p', `已取到中文 ${latest.materials.zh.version}；尚未取得英文，不构成双语发布`, 'material-line'));
      }
    }
    blocks.push(row);
  }

  // 前任回查：被撤回/转交的资格下已经办完的内容按原版本保留。
  const historyBlock = build('div', '', 'history-block');
  historyBlock.append(build('h4', '往期领取（按原版本保留）'));
  const history = grants
    .filter(grant => grant.status !== 'active')
    .map(grant => ({ grant, claim: latestClaimForGrant(grant.id) }))
    .filter(entry => entry.claim);
  if (!history.length) {
    historyBlock.append(build('p', '暂无已撤回资格的领取记录。', 'muted'));
  } else {
    const list = build('ul');
    for (const { grant, claim } of history) {
      const revoked = grant.revokeReason === 'reassigned' ? '已转交' : '已撤回';
      list.append(build(
        'li',
        `${grant.reviewer} · ${scopeLabel(grant.scope)} · 第 ${grant.version} 版（${revoked}，${new Date(grant.revokedAt).toLocaleString()}） · ${claimStatusLabel(claim)} · ${materialSummary(claim)}`,
      ));
    }
    historyBlock.append(list);
  }
  blocks.push(historyBlock);
  grantList.replaceChildren(...blocks);
}

function renderPendingClaim() {
  const live = pendingClaim ? findClaim(pendingClaim.id) : null;
  pendingClaim = live && live.status !== 'completed' ? live : null;
  if (!pendingClaim) {
    claimList.replaceChildren();
    return;
  }
  const lines = [build('p', `${pendingClaim.reviewer} · ${scopeLabel(pendingClaim.scope)} · ${claimStatusLabel(pendingClaim)}`)];
  if (pendingClaim.materials?.zh) {
    lines.push(build('p', `中文已取到 ${pendingClaim.materials.zh.version}（${pendingClaim.materials.zh.count} 条）`));
  }
  if (pendingClaim.phase === 'en' && pendingClaim.status === 'loading') {
    lines.push(build('p', '正在等待英文资料响应。此时撤回或转交双语资格，这次领取不计入当前资格。'));
  }
  if (pendingClaim.status === 'invalid' || pendingClaim.status === 'failed') {
    lines.push(build('p', `本次领取未完成：${invalidReasonLabel(pendingClaim.invalidReason)}`));
    if (pendingClaim.lateEnglish && pendingClaim.materials?.en) {
      lines.push(build('p', `英文 ${pendingClaim.materials.en.version} 在撤回后返回，未采用。`));
    }
  }
  claimList.replaceChildren(...lines);
}

function renderAll() {
  renderReceipts();
  refreshGrantSelects();
  renderGrants();
  renderPendingClaim();
}

async function startClaim(grant, includeEnglish) {
  grantStatus.textContent = '';
  let claim;
  try {
    claim = createClaim(grant.id, { includeEnglish });
  } catch (error) {
    grantStatus.textContent = error.message;
    return;
  }
  pendingClaim = claim;
  renderAll();
  try {
    if (claim.requestEnglish) {
      // 两段式：先取中文并停在「等待英文资料」，再取英文。便于演示中途改权限。
      await runChinesePhase(claim.id);
      pendingClaim = findClaim(claim.id);
      renderAll();
      const result = await runEnglishPhase(claim.id);
      pendingClaim = result;
      finishClaimMessage(result);
    } else {
      const result = await runChinesePhase(claim.id);
      pendingClaim = result;
      finishClaimMessage(result);
    }
  } finally {
    renderAll();
  }
}

function finishClaimMessage(result) {
  if (!result) return;
  if (result.status === 'completed') {
    if (result.scope === 'bilingual' && !result.materials?.en) {
      grantStatus.textContent = `${result.reviewer} 只取到中文材料：${materialSummary(result)}；未取得英文，不构成双语发布`;
    } else {
      grantStatus.textContent = `${result.reviewer} 已取得${scopeLabel(result.scope)}材料：${materialSummary(result)}`;
    }
  } else if (result.status === 'invalid' || result.status === 'failed') {
    grantStatus.textContent = `${result.reviewer} 本次领取未完成：${invalidReasonLabel(result.invalidReason)}`;
  }
}

trialForm.addEventListener('submit', async event => {
  event.preventDefault();
  const fields = new FormData(trialForm);
  const recipe = fields.get('recipe');
  const variant = fields.get('variant');
  const grantId = fields.get('grant');
  const submitButton = trialForm.querySelector('button[type=submit]');
  if (!Object.hasOwn(recipes, recipe)) return;

  if (grantId) {
    const grant = findGrant(grantId);
    if (!grant || grant.status !== 'active') {
      status.textContent = '该复核资格已撤回，不能领取交班材料';
      return;
    }
    if (recipe !== 'explain') {
      status.textContent = '交班复核资格只办理「双语办理交接」场景';
      return;
    }
    submitButton.disabled = true;
    status.textContent = '正在办理试测';
    const claim = createClaim(grant.id, { includeEnglish: variant === 'detail' });
    pendingClaim = claim;
    renderAll();
    try {
      let result = await runChinesePhase(claim.id);
      if (result.status === 'loading' && result.phase === 'en' && result.requestEnglish) {
        result = await runEnglishPhase(claim.id);
      }
      pendingClaim = result;
      showRows(result.rows ?? []);
      if (result.status === 'completed') {
        const englishNote = result.scope === 'bilingual' && !result.materials?.en ? '；未取英文，不构成双语发布' : '';
        status.textContent = `已完成 ${result.rows.length} 项 · ${materialSummary(result)}${englishNote}`;
      } else {
        status.textContent = `本次领取未完成：${invalidReasonLabel(result.invalidReason)}`;
      }
    } finally {
      submitButton.disabled = false;
      renderAll();
    }
    return;
  }

  submitButton.disabled = true;
  status.textContent = '正在办理试测';
  try {
    const start = performance.now();
    const rows = await recipes[recipe](variant);
    const resources = performance.getEntriesByType('resource')
      .filter(entry => entry.startTime >= start && entry.name.startsWith(location.origin + '/'))
      .map(entry => ({
        url: new URL(entry.name).pathname,
        start: Math.round(entry.startTime - start),
        finish: Math.round(entry.responseEnd - start),
        transferBytes: entry.transferSize,
        encodedBytes: entry.encodedBodySize,
      }));
    const transferBytes = resources.reduce((sum, resource) => sum + resource.transferBytes, 0);
    const id = crypto.randomUUID();
    const run = { id, recipe, variant, rows, resources, transferBytes };
    const history = readRecords(TRIALS_KEY);
    localStorage.setItem(TRIALS_KEY, JSON.stringify([...history, run]));
    showRows(rows);
    status.textContent = `已完成 ${rows.length} 项，浏览器传输 ${transferBytes} B`;
    refreshRuns();
    runSelect.value = id;
  } catch {
    status.textContent = '本次试测未完成，可以重新进入页面再试';
  } finally {
    submitButton.disabled = false;
  }
});

acceptanceForm.addEventListener('submit', event => {
  event.preventDefault();
  const run = readRecords(TRIALS_KEY).find(item => item.id === runSelect.value);
  if (!run) return;
  const limit = Number(acceptanceForm.elements.limit.value);
  const registration = normalizeRegistration(acceptanceForm.elements.registration.value);
  if (!registration) {
    acceptanceStatus.textContent = '交班编号不能为空';
    return;
  }
  const qualification = qualificationSummaryForRegistration(registration);
  const signerGrantId = acceptanceForm.elements.signer.value;
  const signerGrant = signerGrantId ? findGrant(signerGrantId) : qualification.grant;
  const basisClaimId = acceptanceForm.elements.claim.value;
  let basisClaim = basisClaimId ? findClaim(basisClaimId) : null;
  if (!basisClaim && signerGrant) {
    basisClaim = currentClaimForGrant(signerGrant.id) ?? latestClaimForGrant(signerGrant.id);
  }
  if (!basisClaim && !signerGrantId) basisClaim = qualification.claim;
  receipt = {
    id: crypto.randomUUID(),
    registration,
    runId: run.id,
    recipe: run.recipe,
    variant: run.variant,
    transferBytes: run.transferBytes,
    budgetBytes: limit,
    verdict: run.transferBytes <= limit ? '通过' : '超限',
    result: run.rows,
    issuedAt: new Date().toISOString(),
    handover: claimSnapshot(basisClaim),
  };
  const history = readRecords(RECEIPTS_KEY);
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify([...history, receipt]));
  acceptanceStatus.textContent = `${receipt.verdict} · ${receipt.transferBytes} / ${limit} B · ${qualification.text}`;
  exportButton.disabled = false;
  grantReceiptSelect.value = receipt.id;
  renderAll();
});

exportButton.addEventListener('click', () => {
  if (!receipt) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], {
    type: 'application/json',
  }));
  link.download = `chunk-trial-${receipt.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

grantForm.addEventListener('submit', event => {
  event.preventDefault();
  const input = new FormData(grantForm);
  const item = receiptById(input.get('receipt'));
  if (!item) {
    grantStatus.textContent = '请先签发一笔交班回执';
    return;
  }
  try {
    const { grant, replaced } = grantScope({
      receiptId: item.id,
      registration: receiptNumber(item),
      reviewer: input.get('reviewer'),
      scope: input.get('scope'),
    });
    const suffix = replaced.length
      ? `；已转交：${replaced.map(prev => prev.reviewer).join('、')} 的双语资格同时撤回`
      : '';
    grantStatus.textContent = `已授予 ${grant.reviewer} · ${scopeLabel(grant.scope)}（第 ${grant.version} 版）${suffix}`;
    grantForm.elements.reviewer.value = '';
    renderAll();
  } catch (error) {
    grantStatus.textContent = error.message;
  }
});

verifyForm.addEventListener('submit', async event => {
  event.preventDefault();
  const file = verifyForm.elements.file.files?.[0];
  if (!file) return;
  verifyStatus.textContent = '正在核对';
  verifyResult.replaceChildren();
  try {
    const parsed = JSON.parse(await file.text());
    const check = verifyReceiptFile(parsed);
    verifyStatus.textContent = check.current ? '回执仍为当前有效资格' : '回执不能代表当前双语资格';
    const list = build('ul');
    for (const reason of check.reasons) list.append(build('li', reason));
    verifyResult.replaceChildren(build('p', `当前：${check.liveText}`), list);
  } catch {
    verifyStatus.textContent = '回执文件无法解析';
  }
});

grantReceiptSelect.addEventListener('change', renderGrants);
acceptanceForm.elements.registration.addEventListener('input', refreshSnapshotClaims);
signerSelect.addEventListener('change', () => {
  snapshotClaimSelect.value = '';
});

refreshRuns();
renderAll();

// 供页面内调试/自动化核对使用；不改变页面行为。
window.chunkTrials = {
  receiptById,
  pendingClaim: () => pendingClaim,
  refresh: renderAll,
};
