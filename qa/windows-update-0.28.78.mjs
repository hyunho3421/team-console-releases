import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const earlier = '0.28.77';
const next = '0.28.78';
const base = 'https://github.com/hyunho3421/team-console-releases/releases';
const root = await mkdtemp(path.join(process.env.RUNNER_TEMP, 'jp78-update-'));
const appDir = path.join(root, 'app');
const exe = path.join(appDir, 'jp-console.exe');
const profile = path.join(process.env.APPDATA, 'com.teamconsole.app');
const hostDir = path.join(profile, 'windows', 'host');
const descriptor = path.join(hostDir, 'host.json');
const project = path.join(root, 'project');
const configPath = path.join(profile, 'projects.json');
const runtimePath = path.join(profile, 'runtime.json');
const configBackupPath = configPath + '.bak';
const sentinel = path.join(project, 'project.txt');
const member = { id: randomUUID(), sessionId: randomUUID(), runId: randomUUID() };
const team = randomUUID();
const sha = data => createHash('sha256').update(data).digest('hex');

async function waitFor(probe, label, timeout = 75000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) { lastError = error; }
    await sleep(400);
  }
  throw new Error('Timed out: ' + label, { cause: lastError });
}

async function get(url) {
  const response = await fetch(url, { headers: url.endsWith('/latest.json') ? {Accept:'application/json'} : {}, signal: AbortSignal.timeout(90000) });
  assert.equal(response.status, 200, url);
  return Buffer.from(await response.arrayBuffer());
}

const latest = JSON.parse(await get(base + '/latest/download/latest.json'));
assert.ok([earlier, next].includes(latest.version), 'Unexpected production feed version: ' + latest.version);
const phase = process.env.JP_UPDATE_PHASE;
assert.ok(['draft', 'candidate', 'production'].includes(phase));
const draft = phase === 'draft';
const production = phase === 'production';
assert.equal(latest.version, production ? next : earlier, 'The current production feed must match the test phase');
const asset = 'JPConsole_' + next + '_x64-setup.exe';
const assetUrl = base + '/download/v' + next + '/' + asset;
const assetApi = 'https://api.github.com/repos/hyunho3421/team-console-releases';
const { JP_DRAFT_TOKEN: draftToken, ...runnerEnv } = process.env;
async function draftGet(route, accept) {
  assert.ok(draftToken, 'Draft download requires the repository workflow token');
  const response = await fetch(assetApi + route, {
    headers: { Accept: accept, Authorization: 'Bearer ' + draftToken },
    signal: AbortSignal.timeout(90000),
  });
  assert.equal(response.status, 200, route);
  return Buffer.from(await response.arrayBuffer());
}
let readAsset = suffix => get(assetUrl + suffix);
if (draft) {
  const metadata = JSON.parse(await draftGet('/releases/495758450', 'application/vnd.github+json'));
  assert.ok(metadata.draft && metadata.prerelease);
  assert.equal(metadata.tag_name, 'v' + next);
  readAsset = suffix => {
    const item = metadata.assets.find(row => row.name === asset + suffix);
    assert.ok(item && item.state === 'uploaded');
    return draftGet('/releases/assets/' + item.id, 'application/octet-stream');
  };
}
const signature = (await readAsset('.sig')).toString().trim();
assert.ok(signature);
if (!draft) {
  const manifest = production ? latest : JSON.parse(await get(base + '/download/v' + next + '/latest.json'));
  assert.equal(manifest.version, next);
  assert.equal(manifest.platforms['windows-x86_64'].url, assetUrl);
  assert.equal(manifest.platforms['windows-x86_64'].signature, signature);
}
const expectedInstallerSha = process.env.JP_EXPECTED_INSTALLER_SHA256;

assert.match(expectedInstallerSha, /^[0-9a-f]{64}$/);

const installer = await readAsset('');
assert.equal(sha(installer), expectedInstallerSha);
const signedBundle = path.join(root, asset);
await writeFile(signedBundle, installer);
const extracted = path.join(root, 'extracted');
execFileSync('7z', ['e', signedBundle, 'jp-console.exe', '-r', '-o' + extracted, '-y']);
const expectedExeSha = sha(await readFile(path.join(extracted, 'jp-console.exe')));
assert.equal((await readAsset('.sha256')).toString().trim(), expectedInstallerSha + '  ' + asset);
console.log(JSON.stringify({ production, feedVersion: latest.version, installerSha256: expectedInstallerSha }));

async function host(action, args = {}) {
  const info = JSON.parse(await readFile(descriptor, 'utf8'));
  return new Promise((resolve, reject) => {
    const sock = net.connect(info.port, '127.0.0.1', () =>
      sock.write(JSON.stringify({ action, token: info.token, ...args }) + '\n'));
    sock.setTimeout(8000, () => sock.destroy(new Error('Host timed out')));
    sock.on('error', reject);
    let reply = '';
    sock.on('data', part => {
      reply += part;
      if (!reply.includes('\n')) return;
      sock.end();
      try { resolve(JSON.parse(reply.split('\n', 1)[0])); } catch (error) { reject(error); }
    });
  });
}

const env = { ...runnerEnv, CT_RUNTIME: 'windows' };
const ui = (pid, action = 'Read') => execFileSync('pwsh.exe', [
  '-NoProfile', '-File', 'qa/windows-update-ui-0.28.78.ps1',
  '-AppProcessId', String(pid), '-Action', action,
], { env, windowsHide: true, encoding: 'utf8', timeout: 12000 }).trim();
const readOutput = async () => Buffer.from((await host('read', { ...member, offset: 0 })).data, 'base64').toString();
const pidsAtPath = () => execFileSync('pwsh.exe', ['-NoProfile', '-Command',
  "(Get-Process jp-console -ErrorAction SilentlyContinue | Where-Object Path -eq \$env:JP_QA_EXE | Select-Object -ExpandProperty Id) -join ','"],
  { env: { ...env, JP_QA_EXE: exe }, windowsHide: true, encoding: 'utf8', timeout: 12000 }).trim().split(',').filter(Boolean).map(Number);

assert.ok(!pidsAtPath().length);
await assert.rejects(readFile(configPath), { code: 'ENOENT' });
await Promise.all([mkdir(hostDir, { recursive: true }), mkdir(project)]);
await writeFile(configPath, JSON.stringify({
  activeTeamId: team,
  teams: [{ id: team, name: 'Isolated updater project', dir: project, members: [
    { ...member, name: 'ConPTY test shell', role: 'worker', provider: 'codex', dir: project, runtime: 'windows' },
  ] }],
  settings: { wikiEnabled: false, multiAccount: { claude: true }, defaultAccountNames: { 'windows:claude': 'Release fixture account' } },
}));
await copyFile(configPath, configBackupPath);
await writeFile(runtimePath, '{"mode":"windows","selected":"windows","distro":""}');
const projectProof = 'private fixture ' + randomUUID();
await writeFile(sentinel, projectProof);

const oldInstaller = path.join(root, 'previous.exe');
const previous = await get(base + '/download/v' + earlier + '/JPConsole_' + earlier + '_x64-setup.exe');
assert.equal(sha(previous), '34ca7ed5625c7a459feab2573b5bd5b3c4dc310021cda87d481a0448a19efed5');
await writeFile(oldInstaller, previous);
execFileSync(oldInstaller, ['/S', '/D=' + appDir], { windowsVerbatimArguments: true, timeout: 150000 });
assert.equal(sha(await readFile(exe)), '780ae5cd61abd50d9deb95b2574af028ebeeb4ef550659e9d3bf311020567bb8');
const hostExe = path.join(hostDir, 'isolated-session-host.exe');
await copyFile(exe, hostExe);
const oldHost = spawn(hostExe, ['--session-host', descriptor], { env, cwd: appDir, windowsHide: true, stdio: 'ignore' });
let desktopPid;
try {
  await waitFor(async () => (await host('ping')).ok, 'baseline host');
  const child = await host('start', { ...member, program: process.env.ComSpec, args: ['/d','/q'], cwd: project, cols: 90, rows: 27 });
  assert.equal(child.ok, true);
  assert.ok(child.pid > 0);
  await host('write', { ...member, data: '\x1b[1;1R' });
  desktopPid = Number(execFileSync('pwsh.exe', ['-NoProfile', '-File', 'qa/windows-update-ui-0.28.78.ps1', '-Action', 'Start', '-Executable', exe], { env, encoding: 'utf8', timeout: 12000 }).trim());
  console.log(JSON.stringify({ desktopPid, oldHostPid: oldHost.pid }));
  let lastScreen = '';
  await waitFor(() => {
    const screen = ui(desktopPid);
    if (screen !== lastScreen) {
      lastScreen = screen;
      console.log('Window controls:', screen.split('\n').slice(0, 35).join(' | '));
    }
    if (screen.includes('초기 설정 닫기')) ui(desktopPid, 'DismissSetup');
    return screen.includes('앱 업데이트 · 현재 ' + earlier);
  }, 'running public 0.28.77');
  const beforeOutput = 'JP57-BEFORE-' + member.id;
  assert.equal((await host('write', { ...member, data: 'echo JP57^-BEFORE-' + member.id + '\r' })).ok, true);
  await waitFor(async () => (await readOutput()).includes(beforeOutput), 'old PTY output');
  console.log(JSON.stringify({ baseline: earlier, baselineGuiPid: desktopPid, hostPid: oldHost.pid, shellPid: child.pid, conversation: member.sessionId }));
  let banner;
  let originalSettings;
  let originalRuntime;
  let originalConfigBackup;
  if (production) {
    banner = await waitFor(() => {
      const screen = ui(desktopPid).replace(/\s+/g, ' ');
      const notice = screen.match(/JP 콘솔\s+0\.28\.78\s+업데이트가 있습니다\.?/);
      if (notice) return notice[0];
      if (screen.includes('업데이트가 있습니다') && screen.includes('0.28.78 사용 가능')) return 'JP 콘솔 0.28.78 업데이트가 있습니다.';
      return false;
    }, 'automatic production update banner');
    console.log('Update banner observed:', banner);
    ui(desktopPid, 'Open');
    console.log('Clicked Update on the automatic notification');
    const dialog = await waitFor(() => {
      const screen = ui(desktopPid);
      return screen.includes('업데이트하고 다시 시작') && screen;
    }, 'update dialog');
    assert.ok(dialog.includes(earlier) && dialog.includes(next), 'update dialog must show earlier and next versions');
    originalSettings = await readFile(configPath);
    originalRuntime = await readFile(runtimePath);
    originalConfigBackup = await readFile(configBackupPath);
    ui(desktopPid, 'Install');
    console.log('Clicked Update and Restart');
  } else {
    originalSettings = await readFile(configPath);
    originalRuntime = await readFile(runtimePath);
    originalConfigBackup = await readFile(configBackupPath);
    process.kill(desktopPid);
    await waitFor(() => !pidsAtPath().includes(desktopPid), 'baseline GUI exit');
    const candidate = path.join(root, 'candidate.exe');
    await writeFile(candidate, installer);
    execFileSync(candidate, ['/S', '/UPDATE', '/R', '/D=' + appDir], {
      windowsVerbatimArguments: true, stdio: 'ignore', timeout: 150000,
    });
    console.log('Ran the candidate NSIS in update and restart mode');
  }
  await waitFor(() => !pidsAtPath().includes(desktopPid), '0.28.77 exits for signed NSIS', 150000);
  const relaunchedPid = await waitFor(() => pidsAtPath().find(id => id !== desktopPid), 'automatic relaunch', 160000);
  const installedSha = sha(await readFile(exe));
  console.log(JSON.stringify({ relaunchedPid, installedSha, expectedExeSha }));
  assert.equal(installedSha, expectedExeSha, 'Installed file must match the EXE extracted from the signed NSIS');
  await waitFor(() => ui(relaunchedPid).includes('앱 업데이트 · 현재 ' + next), 'running 0.28.78');
  const menu = ui(relaunchedPid).split(/\r?\n/).map(x=>x.trim());
  assert.ok(menu.includes('운영 센터') && !menu.includes('통계'), 'standalone statistics button removed');
  console.log('Verified removal of standalone statistics button');
  ui(relaunchedPid, 'Ops');
  await waitFor(() => { const view = ui(relaunchedPid); return ['운영 센터 닫기','세션 현황','진단 및 복구','응답과 알림','기록 검색','변경 파일','팀 구성','사용량과 효율','자동화','세션 찾기'].every(name => view.includes(name)); }, 'operations center desktop controls');
  ui(relaunchedPid, 'OpsClose');
  await waitFor(() => !ui(relaunchedPid).includes('운영 센터 닫기'), 'operations center closed');
  console.log('Verified desktop operations center and eight menus');
  ui(relaunchedPid, 'Build');
  await waitFor(() => ui(relaunchedPid).includes('프로필 추가'), 'installed shared build console query');
  const helpers = path.join(profile, 'windows', 'helpers-' + next);
  for(const [file,digest] of Object.entries({"mailbox_dispatch.py":"81f9eb0515e14a457e440d8ee917c8d44fe6cb11a67f68a8b4f09def59c3c336","mail_notices.py":"78ba92778b7be887a715ecbd9aeadbee22b7966543f12daa29a6ea6dc1ef0f06","build_jobs.py":"f9cec539a6bb5f74fb35b70bb68e059f55c4e29847970d2c46a74d3a5038f065","build_mailbox.py":"b9058b6e223d4c477e95b04c416065e8fdcc4c90393e6cd3dd524ed4c30bfce9","codex_native.py":"475eb3a6722177d13ed8af89645fb022038665e55a7d90a8b7b0fa46b569e78a","mailbox.py":"7b64d5fe64cf4c54b9a44664920d94a184a8d7cdcc54d749910c59a56355f282","mailbox_core.py":"040604f905681b7534822dd5dda9a20b6278e20da049c36f8ab46738633fc285","build_runner.py":"52a7a32fa5a0dd997fd7770ded324099f0c519ccc8a9155d8627c08c22fd9d50","llm_wiki.py":"693c232d25654a908de2a9b9b6c6874b9925dc244810d5ce13eefae60af943a4","openrouter.py":"3485e242b21acf67f440c04360b00504219cb6f0da7f95c7d35eb25443ac8fa6","task_usage.py":"282d33c79e266331e8bee2ca0705951ea8808be8c49008321e6590500a472168","agents.py":"05d08601f7ca8c991974e5c50f98efc47ee29b16ec402822cc66a3337cef3211","native_control.py":"232a8409ca65b8f0390acb483134e3e7b5540a74a03fbc6930c24c06c40c9dcf","claude_resume.py":"a914919c28f293b9c09ba3a6810d27e4e18babd0e86ead57ca37e2ed380eed21"})) assert.equal(sha((await readFile(path.join(helpers,file),'utf8')).replaceAll('\r\n','\n')),digest,file);
  console.log('Verified 12 installed Windows helpers');
  const listRequest = JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/list', params:{}}) + '\n';
  const tools = JSON.parse(execFileSync(path.join(appDir,'runtime','windows-python','python.exe'), ['-X','utf8','-c', 'import sys,runpy; sys.path.insert(0,sys.argv[1]); runpy.run_module("mailbox_mcp",run_name="__main__")',helpers], {
    input:listRequest, encoding:'utf8', env:{...env,TC_NATIVE_ROOT:path.join(profile,'windows'),
    TC_MAILBOX_DIR:root,TC_MEMBER_ID:member.id,TC_SESSION_ID:member.sessionId,TC_ROLE:'lead',TC_PROVIDER:'codex'}
  })).result.tools;
  assert.ok(tools.some(tool => tool.name === 'qa_register_test_account'));
  assert.ok(tools.some(tool => tool.name === 'save_handoff_checkpoint'));
  for (const name of ['build_profile_request','build_list','build_submit','build_result','build_cancel']) assert.ok(tools.some(t => t.name === name), name);
  console.log('Installed build UI and all five build MCP tools verified for the lead');
  for (const name of ['list_pending_messages','read_pending_message']) assert.ok(tools.some(t => t.name === name), name);
  assert.ok(tools.find(t => t.name === 'acknowledge_message').inputSchema.properties.read_token);
  // A separate mailbox populated exclusively with synthetic data. Each call starts a fresh stdio server.
  const box = await mkdtemp(path.join(root,'test-inbox-'));
  const mid = Date.now()+'-abc12345';
  const text = 'A long report\n'.repeat(400);
  const receiver = {id:member.id, name:'lead', teamId:team, sessionId:member.sessionId, role:'lead', provider:'codex', runtime:'windows'};
  await mkdir(path.join(box,'messages'));
  await writeFile(path.join(box,'transport.json'), JSON.stringify({runtime:'windows',members:[receiver]}));
  await writeFile(path.join(box,'messages',mid+'.json'),JSON.stringify({
    id:mid, status:'pending', deferredCode:'busy', from:'worker', fromId:'test-worker', teamId:team,
    toId:member.id, toSessionId:member.sessionId, toProvider:'codex', toRuntime:'windows', text
  }));
  function inbox(name, args={}) {
    const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n';
    const result=JSON.parse(execFileSync(path.join(appDir,'runtime','windows-python','python.exe'),
      ['-X','utf8','-c','import sys,runpy; sys.path.insert(0,sys.argv[1]); runpy.run_module("mailbox_mcp",run_name="__main__")',helpers],
      {input,encoding:'utf8',timeout:15000,env:{...env,TC_NATIVE_ROOT:box,TC_MAILBOX_DIR:box,TC_MEMBER_ID:member.id,TC_SESSION_ID:member.sessionId,TC_ROLE:'lead',TC_PROVIDER:'codex'}})).result;
    assert.equal(result.isError,false,JSON.stringify(result));
    return result.content[0].text;
  }
  assert.equal(JSON.parse(inbox('list_pending_messages')).messages[0].id,mid);
  const first=JSON.parse(inbox('read_pending_message',{message_id:mid}));
  assert.ok(first.next_cursor && !first.read_token);
  const last=JSON.parse(inbox('read_pending_message',{message_id:mid,cursor:first.next_cursor}));
  assert.equal(first.text+last.text,text);
  assert.ok(last.read_token);
  assert.equal(JSON.parse(inbox('list_pending_messages')).messages.length,1);
  const ack={message_id:mid,read_token:last.read_token};
  assert.notEqual(inbox('acknowledge_message',ack),inbox('acknowledge_message',ack));
  assert.equal(JSON.parse(inbox('list_pending_messages')).messages.length,0);
  assert.equal(JSON.parse(await readFile(path.join(box,'recent.json'),'utf8'))[0].status,'delivered');
  console.log('Installed inbox verified: paged read, explicit receipt, reconnect and retry');
  const nativeEnv = JSON.parse(execFileSync(path.join(appDir, 'runtime', 'windows-python', 'python.exe'), [
    '-X', 'utf8', '-c',
    'import sys,runpy; sys.path.insert(0,sys.argv[1]); sys.argv=["native_control.py","env"]; runpy.run_module("native_control",run_name="__main__")',
    helpers,
  ], { input: '{}', encoding: 'utf8', env: { ...env, TC_NATIVE_ROOT: path.join(profile, 'windows'), CT_TEST: '1' } }));
  assert.ok(nativeEnv.tools && typeof nativeEnv.tools === 'object');
  console.log('Installed native environment helper loaded the packaged Muse module');
  const saved = JSON.parse(await readFile(configPath, 'utf8'));
  assert.equal(saved.activeTeamId, team);
  assert.equal(saved.teams[0].members[0].sessionId, member.sessionId);
  assert.equal(saved.settings.multiAccount.claude, true);
  assert.equal(saved.settings.wikiEnabled, false);
  assert.equal(saved.settings.defaultAccountNames['windows:claude'], 'Release fixture account');
  assert.equal(await readFile(sentinel, 'utf8'), projectProof);
  assert.ok((await readFile(configPath)).equals(originalSettings));
  assert.ok((await readFile(runtimePath)).equals(originalRuntime));
  assert.ok((await readFile(configBackupPath)).equals(originalConfigBackup));
  if (production) {
    const backups = path.join(profile, 'updates', 'backups');
    const names = (await readdir(backups)).filter(name => name.startsWith(earlier + '-'));
    assert.equal(names.length, 1);
    assert.ok((await readFile(path.join(backups, names[0], 'projects.json'))).equals(originalSettings));
    assert.ok((await readFile(path.join(backups, names[0], 'runtime.json'))).equals(originalRuntime));
    assert.ok((await readFile(path.join(backups, names[0], 'projects.json.bak'))).equals(originalConfigBackup));
  }
  const session = (await host('alive')).sessions.find(row => row.id === member.id);
  assert.equal(session.pid, child.pid);
  assert.equal(session.runId, member.runId);
  assert.equal(oldHost.exitCode, null);
  assert.ok((await readOutput()).includes(beforeOutput));
  const afterOutput = 'JP57-AFTER-' + member.id;
  assert.equal((await host('write', { ...member, data: 'echo JP57^-AFTER-' + member.id + '\r' })).ok, true);
  await waitFor(async () => (await readOutput()).includes(afterOutput), 'preserved session responds to new input');
  console.log(JSON.stringify({
    mode: production ? 'production-updater' : draft ? 'draft-nsis' : 'candidate-nsis', installed: next,
    relaunchedPid, banner, installedBinarySha256: expectedExeSha,
    projectAndSettingsPreserved: true, ...(production ? { backupBytesMatch: true } : {}),
    hostPidPreserved: oldHost.pid, shellPidPreserved: session.pid,
    sessionIdPreserved: member.sessionId, runIdPreserved: member.runId, previousOutputAndNewInput: true,
  }));
} finally {
  await host('stop', member).catch(() => {});
  for (const pid of pidsAtPath()) {
    try { process.kill(pid); } catch {}
  }
  oldHost.kill();
}
