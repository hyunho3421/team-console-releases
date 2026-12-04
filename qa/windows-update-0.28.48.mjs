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
const production = process.argv[2] === 'production';
const earlier = '0.28.47';
const next = '0.28.48';
const base = 'https://github.com/hyunho3421/team-console-releases/releases';
const root = await mkdtemp(path.join(process.env.RUNNER_TEMP, 'jp48-update-'));
const appDir = path.join(root, 'app');
const exe = path.join(appDir, 'jp-console.exe');
const profile = path.join(process.env.APPDATA, 'com.teamconsole.app');
const hostDir = path.join(profile, 'windows', 'host');
const descriptor = path.join(hostDir, 'host.json');
const project = path.join(root, 'project');
const configPath = path.join(profile, 'projects.json');
const runtimePath = path.join(profile, 'runtime.json');
const sentinel = path.join(project, 'project.txt');
const member = { id: randomUUID(), sessionId: randomUUID() };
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
  const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
  assert.equal(response.status, 200, url);
  return Buffer.from(await response.arrayBuffer());
}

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

const reservation = net.createServer();
await new Promise(done => reservation.listen(0, '127.0.0.1', done));
const port = reservation.address().port;
await new Promise(done => reservation.close(done));
const env = {
  ...process.env,
  CT_RUNTIME: 'windows',
  WEBVIEW2_USER_DATA_FOLDER: path.join(root, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
};
let connection;
let requestId = 0;
async function connect() {
  const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) });
  const target = (await response.json()).find(item => item.url.includes('tauri.localhost'));
  if (!target) return false;
  connection = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    connection.addEventListener('open', resolve, { once: true });
    connection.addEventListener('error', reject, { once: true });
  });
  return true;
}
async function script(expression) {
  const socket = connection;
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(() => complete(new Error('WebView evaluate timed out')), 12000);
    function complete(error, value) {
      clearTimeout(timer);
      socket.removeEventListener('message', receive);
      if (error) reject(error); else resolve(value);
    }
    function receive(event) {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      const result = message.result;
      if (!result || result.exceptionDetails) complete(new Error(result?.exceptionDetails?.exception?.description ?? JSON.stringify(message.error)));
      else complete(null, result.result.value);
    }
    socket.addEventListener('message', receive);
    try {
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    } catch (error) { complete(error); }
  });
}
const invoke = (name, args = {}) => script('window.__TAURI_INTERNALS__.invoke(' + JSON.stringify(name) + ',' + JSON.stringify(args) + ')');
const readOutput = async () => Buffer.from((await host('read', { ...member, offset: 0 })).data, 'base64').toString();
const versionText = () => script("document.querySelector('[data-update-button]')?.getAttribute('aria-label')");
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
  settings: { wikiEnabled: false, multiAccount: { claude: true } },
}));
await writeFile(runtimePath, '{"mode":"windows","selected":"windows","distro":""}');
const projectProof = 'private fixture ' + randomUUID();
await writeFile(sentinel, projectProof);

const oldInstaller = path.join(root, 'previous.exe');
const previous = await get(base + '/download/v' + earlier + '/JPConsole_' + earlier + '_x64-setup.exe');
assert.equal(sha(previous), '16a8782e0e0aab8297c8ec92d3efef9f25060158f2062c53496feffd682ee4cc');
await writeFile(oldInstaller, previous);
execFileSync(oldInstaller, ['/S', '/D=' + appDir], { windowsVerbatimArguments: true, timeout: 150000 });
assert.equal(sha(await readFile(exe)), '92645af53b9eb9190fc59a7cf8605bd1493bd581a5ee0bd75c29b4f0a76495cd');
const hostExe = path.join(hostDir, 'isolated-session-host.exe');
await copyFile(exe, hostExe);
const oldHost = spawn(hostExe, ['--session-host', descriptor], { env, cwd: appDir, windowsHide: true, stdio: 'ignore' });
let desktop;
try {
  await waitFor(async () => (await host('ping')).ok, 'baseline host');
  const child = await host('start', { ...member, program: process.env.ComSpec, args: ['/d','/q'], cwd: project, cols: 90, rows: 27 });
  assert.equal(child.ok, true);
  assert.ok(child.pid > 0);
  await host('write', { ...member, data: '\x1b[1;1R' });
  desktop = spawn(exe, [], { env, cwd: appDir, windowsHide: true, stdio: 'ignore' });
  await waitFor(connect, 'baseline WebView');
  await waitFor(async () => (await versionText())?.includes(earlier), 'running public 0.28.47');
  for (const name of ['초기 설정 닫기', '시작 준비 닫기']) {
    await script("Array.from(document.querySelectorAll('[data-setup-wizard] button')).find(b => b.getAttribute('aria-label') === " + JSON.stringify(name) + ")?.click()");
  }
  assert.equal((await invoke('config_get')).activeTeamId, team);
  await waitFor(async () => (await invoke('pty_alive')).includes(member.id), 'older app sees live session');
  const beforeOutput = 'JP48-BEFORE-' + member.id;
  assert.equal((await host('write', { ...member, data: 'echo JP48^-BEFORE-' + member.id + '\r' })).ok, true);
  await waitFor(async () => (await readOutput()).includes(beforeOutput), 'old PTY output');
  console.log(JSON.stringify({ baseline: earlier, baselineGuiPid: desktop.pid, hostPid: oldHost.pid, shellPid: child.pid, conversation: member.sessionId }));
  if (production) {
    const expectedExeSha = process.env.JP_EXPECTED_EXE_SHA256;
    assert.match(expectedExeSha, /^[0-9a-f]{64}$/);
    const latest = JSON.parse(await get(base + '/latest/download/latest.json'));
    assert.equal(latest.version, next);
    const banner = await waitFor(async () => {
      const notice = await script("document.querySelector('[data-update-notice]')?.innerText");
      return notice?.includes(next) && notice;
    }, 'automatic production update banner');
    await script("document.querySelector('[data-update-notice] button').click()");
    const dialog = await waitFor(() => script("document.querySelector('[data-update-dialog][open]')?.innerText"), 'update dialog');
    assert.ok(dialog.includes(earlier) && dialog.includes(next) && dialog.includes('업데이트하고 다시 시작'));
    const originalSettings = await readFile(configPath);
    const originalRuntime = await readFile(runtimePath);
    const button = "document.querySelector('[data-update-install]')";
    assert.ok(await script('Boolean(' + button + ' && !' + button + '.disabled)'));
    await script(button + '.click()');
    await waitFor(() => desktop.exitCode === 0, '0.28.47 exits for signed NSIS', 150000);
    connection.close();
    const relaunchedPid = await waitFor(async () => {
      const ids = pidsAtPath();
      return ids.find(id => id !== desktop.pid) && sha(await readFile(exe)) === expectedExeSha && ids[0];
    }, 'new released executable automatically relaunched', 160000);
    await waitFor(connect, 'relaunched WebView');
    await waitFor(async () => (await versionText())?.includes(next), 'running 0.28.48');
    const saved = await invoke('config_get');
    assert.equal(saved.activeTeamId, team);
    assert.equal(saved.teams[0].members[0].sessionId, member.sessionId);
    assert.equal(saved.settings.multiAccount.claude, true);
    assert.equal(saved.settings.wikiEnabled, false);
    assert.equal(await readFile(sentinel, 'utf8'), projectProof);
    assert.ok((await readFile(configPath)).equals(originalSettings));
    assert.ok((await readFile(runtimePath)).equals(originalRuntime));
    const backups = path.join(profile, 'updates', 'backups');
    const names = (await readdir(backups)).filter(name => name.startsWith(earlier + '-'));
    assert.equal(names.length, 1);
    assert.ok((await readFile(path.join(backups, names[0], 'projects.json'))).equals(originalSettings));
    await waitFor(async () => (await invoke('pty_alive')).includes(member.id), 'new app sees same live session');
    const session = (await host('alive')).sessions.find(row => row.id === member.id);
    assert.equal(session.pid, child.pid);
    assert.equal(oldHost.exitCode, null);
    assert.ok((await readOutput()).includes(beforeOutput));
    const afterOutput = 'JP48-AFTER-' + member.id;
    await waitFor(async () => (await invoke('pty_running')).includes(member.id), 'GUI reattaches to preserved terminal');
    await invoke('pty_write', { memberId: member.id, data: 'echo JP48^-AFTER-' + member.id + '\r' });
    await waitFor(async () => (await readOutput()).includes(afterOutput), 'old session responds to input through new GUI');
    console.log(JSON.stringify({
      installed: next, relaunchedPid, banner, installedBinarySha256: expectedExeSha,
      projectAndSettingsPreserved: true, backupBytesMatch: true,
      hostPidPreserved: oldHost.pid, shellPidPreserved: session.pid,
      sessionIdPreserved: member.sessionId, previousOutputAndNewGuiInput: true,
    }));
  }
} finally {
  connection?.close();
  await host('stop', member).catch(() => {});
  for (const pid of pidsAtPath()) {
    try { process.kill(pid); } catch {}
  }
  oldHost.kill();
}
