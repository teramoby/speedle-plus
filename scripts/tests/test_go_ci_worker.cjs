/* Exercise the protected reusable worker without GitHub, host services or real Go tests. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const test = require('node:test');
const realBash = spawnSync('bash', ['-c', 'command -v bash'], {encoding: 'utf8'}).stdout.trim();
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/go-ci-worker.yml'), 'utf8');
const pool = ['self-hosted', 'Linux', 'X64', 'speedle-linux'];
const anyRunner = ['self-hosted', 'speedle-runner'];
const weeklyRunner = ['self-hosted', 'charming-speedle-2'];
// Nightly needs Docker; build and post-merge regression also use Linux.
// Weekly pins a single runner and verifies its full identity at runtime.
const linuxModes = ['build', 'nightly', 'regression'];
const routeFor = mode => mode === 'quick' ? 'ubuntu-latest' : linuxModes.includes(mode) ? pool : mode === 'weekly' ? weeklyRunner : anyRunner;
const repository = 'teramoby/speedle-plus';
function step(name) {
  const parts = source.split(`      - name: ${name}\n`);
  assert.equal(parts.length, 2, `Missing or ambiguous step ${name}`);
  return parts[1].split(/^      - /m, 1)[0];
}
function script(name) {
  const block = step(name);
  const literal = block.split('        run: |\n')[1];
  assert.ok(literal, `Missing shell script ${name}`);
  const lines = [];
  for (const line of literal.split('\n')) {
    if (line && !line.startsWith('          ')) break;
    lines.push(line.slice(10));
  }
  return lines.join('\n').trimEnd();
}
function route(github, inputs, vars = {}) {
  const expression = source.match(/runs-on: >-\n\s+\$\{\{ ([^\n]+) \}\}/)?.[1];
  assert.ok(expression, 'Missing protected routing predicate');
  assert.doesNotMatch(expression.split(' && fromJSON(')[0], /inputs/);
  const lookup = name => {
    function walk(value, keys) {
      if (!keys.length) return value ?? '';
      const [key, ...tail] = keys;
      if (key === '*') return (Array.isArray(value) ? value : []).map(item => walk(item, tail));
      return walk(value?.[key], tail);
    }
    return walk({github, inputs, vars}, name.split('.'));
  };
  // Restrict evaluation to the actual predicate's string/boolean/fromJSON subset.
  const tokens = /\s+|'(?:[^']|'')*'|(?:github|vars)(?:\.(?:[A-Za-z_][\w-]*|\*))+|inputs\.mode|fromJSON|contains|true|false|null|==|!=|&&|\|\||[(),!]/gy;
  let translated = '', offset = 0;
  while (offset < expression.length) {
    tokens.lastIndex = offset; const match = tokens.exec(expression);
    assert.ok(match, `Unsupported predicate near ${expression.slice(offset)}`);
    const token = match[0]; offset = tokens.lastIndex;
    if (token.startsWith("'")) translated += JSON.stringify(token.slice(1, -1).replaceAll("''", "'"));
    else if (token.startsWith('github.') || token.startsWith('vars.') || token === 'inputs.mode') translated += `lookup(${JSON.stringify(token)})`;
    else translated += token;
  }
  return JSON.parse(JSON.stringify(vm.runInNewContext(translated, {lookup, inputs, fromJSON: JSON.parse, contains: (values, value) => values.includes(value)}, {timeout: 100})));
}
function context(eventName, head = repository, repo = repository) {
  return {repository: repo, event_name: eventName,
    ref: eventName === 'pull_request' ? 'refs/pull/7/merge' : 'refs/heads/feature',
    event: {sender: {type: 'User'}, pull_request: {head: {repo: {full_name: head}}, user: {type: 'User'}}}};
}
const testModes = ['test', 'nightly', 'weekly', 'regression'];
const allModes = ['quick', 'lint', 'build', ...testModes];
test('worker owns runner selection and exposes only the mode input, never a caller checkout ref', () => {
  const inputBlock = source.split('\npermissions:', 1)[0];
  assert.match(inputBlock, /^  workflow_call:$/m);
  assert.deepEqual([...inputBlock.matchAll(/^  ([\w-]+):/gm)].map(x => x[1]), ['workflow_call']);
  assert.deepEqual([...source.split(/^jobs:\s*$/m)[1].matchAll(/^  ([\w-]+):\s*$/gm)].map(x => x[1]), ['execute']);
  assert.deepEqual([...inputBlock.matchAll(/^      ([\w-]+):$/gm)].map(x => x[1]), ['mode']);
  assert.match(source, /^permissions:\n  contents: read$/m);
  assert.match(step('Checkout code'), /ref: \$\{\{ github.sha \}\}/);
  assert.match(step('Checkout code'), /persist-credentials: false/);
  assert.match(step('Setup Go'), /uses: actions\/setup-go@[a-f0-9]{40}(?:\s|$)/);
  assert.match(step('Setup Go'), /go-version-file: go\.mod/);
  assert.doesNotMatch(source, /secrets:|secrets\.inherit|\$\{\{\s*inputs\.(?:ref|sha|runner|store_type)/);
});
test('documented Go toolchain guard runs after checkout and setup and rejects version drift', () => {
  const checkout = source.indexOf('      - name: Checkout code\n');
  const setup = source.indexOf('      - name: Setup Go\n');
  const verify = source.indexOf('      - name: Verify documented Go toolchain\n');
  const select = source.indexOf('      - name: Select changed packages\n');
  assert.notEqual(checkout, -1, 'Checkout code step missing');
  assert.notEqual(setup, -1, 'Setup Go step missing');
  assert.notEqual(verify, -1, 'documented Go toolchain guard missing');
  assert.notEqual(select, -1, 'Select changed packages step missing');
  assert.ok(checkout < setup && setup < verify && verify < select,
    'toolchain guard must follow checkout and Setup Go and precede package selection');
  // The README format gate runs on the cheap PR paths; build, nightly, weekly
  // and regression rely on the repository-level regression in the changes job.
  assert.match(step('Verify documented Go toolchain'),
    /^        if: inputs\.mode == 'quick' \|\| inputs\.mode == 'lint'$/m);
  // Only the job-level env may set GOTOOLCHAIN: a step-level override would
  // let a later go command switch away from the verified toolchain.
  // Capture same-line indentation only: `\s` would also match a newline.
  assert.deepEqual([...source.matchAll(/^([ \t]*)GOTOOLCHAIN: (.*)$/gm)].map(match => [match[1], match[2]]),
    [['      ', 'local']], 'only the job-level env may pin GOTOOLCHAIN');
  assert.match(script('Verify documented Go toolchain'), /^python3 -I - <<'PYTHON'$/m,
    'the documented-toolchain check must run Python in isolated mode');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-go-toolchain-'));
  try {
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(bin);
    const stub = path.join(bin, 'go');
    fs.writeFileSync(stub, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.length === 4 && args[0] === 'list' && args[1] === '-m' && args[2] === '-f' && args[3] === '{{.GoVersion}}') {
  if (process.env.FIXTURE_GO_LIST_ERROR) {
    process.stderr.write(process.env.FIXTURE_GO_LIST_ERROR + '\\n');
    process.exit(1);
  }
  process.stdout.write(process.env.FIXTURE_MODULE + '\\n');
} else if (args.length === 2 && args[0] === 'env' && args[1] === 'GOVERSION') {
  process.stdout.write(process.env.FIXTURE_GOVERSION + '\\n');
} else if (args.length === 2 && args[0] === 'env' && args[1] === 'GOTOOLCHAIN') {
  process.stdout.write(process.env.FIXTURE_GOTOOLCHAIN + '\\n');
} else {
  process.stderr.write('unexpected go invocation: ' + args.join(' ') + '\\n');
  process.exit(2);
}
`);
    fs.chmodSync(stub, 0o755);
    const prerequisites = body => `### Prerequisites\n\n${body}\n`;
    const cases = [
      {name: 'matching versions', readme: prerequisites('-   Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'reworded prerequisite', readme: prerequisites('- Go (1.27.4) or newer.'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'Golang alias', readme: prerequisites('-   Golang 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      // Markdown accepts either list style, any of the three bullet markers,
      // emphasis around the tool name or the whole item, and extra whitespace.
      {name: 'asterisk bullet', readme: prerequisites('* Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'plus bullet', readme: prerequisites('+ Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'ordered list marker', readme: prerequisites('1. Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'parenthesised ordered list marker', readme: prerequisites('1) Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'multi-digit ordered list marker', readme: prerequisites('12. Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'emphasised tool name', readme: prerequisites('-   **Go** 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'underscore-emphasised tool name', readme: prerequisites('-   __Go__ 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'emphasised Golang alias', readme: prerequisites('-   **Golang** 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'emphasised prerequisite item', readme: prerequisites('-   **Go 1.27.4 or a newer patch**'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'underscore-emphasised prerequisite item', readme: prerequisites('1. __Go 1.27.4 or a newer patch__'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'emphasised version', readme: prerequisites('-   Go __1.27.4__ or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'surrounding whitespace', readme: prerequisites('   -\t  **Go** 1.27.4 or a newer patch   '), module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'checkout-local re.py is not imported', readme: prerequisites('-   Go 1.27.4 or a newer patch'),
        module: '1.27.4', selected: 'go1.27.4', shadowModule: true, passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'version separated from the Go word', readme: prerequisites('-   Go is required; the documented minimum version is 1.27.4'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      // A comment inside a fenced block is not a section boundary.
      {name: 'fenced comment inside Prerequisites', readme: '### Prerequisites\n\n```sh\n# install Go 1.27.4\n```\n\n-   Go 1.27.4 or a newer patch\n',
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      // Only prose declares the minimum; fenced examples are ignored.
      {name: 'fenced example version is ignored', readme: '### Prerequisites\n\n-   Go 1.27.4 or a newer patch\n\n```sh\n# tested with Go 1.26.10\n```\n',
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'version only in a fenced example', readme: '### Prerequisites\n\n-   Install a recent Go release.\n\n```sh\n$ go version go1.27.4\n```\n',
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      // Only an item or paragraph whose subject is Go or Golang declares the
      // minimum; other tools' versions are not declarations.
      {name: 'version without a Go declaration does not satisfy the guard', readme: prerequisites('-   Tool X 1.27.4 or newer'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      {name: 'Google is not a Go declaration', readme: prerequisites('-   Install Google Chrome 99.0.1'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      {name: 'emphasised Google decoy is not a Go declaration', readme: prerequisites('-   **Google Chrome** 99.0.1'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      {name: 'GoLand is not a Go declaration', readme: prerequisites('-   GoLand 1.27.4 or a newer patch'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      {name: 'ordered list marker without separating space', readme: prerequisites('1.Go 1.27.4 or a newer patch'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      // Other version-shaped tokens in the section are ignored, not fatal.
      {name: 'other tool versions are ignored', readme: prerequisites('-   Go 1.27.4 or a newer patch\n-   CMake 3.30.5 for the container image'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'inline code versions elsewhere are ignored', readme: prerequisites('-   Go 1.27.4 or a newer patch\n-   Tested on `go1.27.5`'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'versioned download links elsewhere are ignored', readme: prerequisites('-   Go 1.27.4 or a newer patch\n-   Download <https://go.dev/dl/go1.27.5.linux-amd64.tar.gz>'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'a versioned link on the declaration line is ignored', readme: prerequisites('-   Go 1.27.4 or a newer patch <https://go.dev/dl/go1.27.5.linux-amd64.tar.gz>'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'a scheme-less versioned path is ignored', readme: prerequisites('-   Go 1.27.4 or a newer patch; see go.dev/dl/go1.27.5.linux-amd64.tar.gz'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'prose declaration without a bullet', readme: prerequisites('Go 1.27.4 or a newer patch is required.'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'three-space declaration indentation', readme: prerequisites('   - Go 1.27.4 or a newer patch'),
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'indented code block is not a declaration', readme: '### Prerequisites\n\nRequires Go 1.26 or newer.\n\n    Go 1.27.4\n',
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      {name: 'tab-indented code block is not a declaration', readme: prerequisites('\tGo 1.27.4 or a newer patch'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      // An ATX closing sequence renders as the same heading text.
      {name: 'ATX closing sequence', readme: '### Prerequisites ###\n\n-   Go 1.27.4 or a newer patch\n', module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      // The guard reads the README in text mode, which normalizes CRLF.
      {name: 'CRLF line endings', readme: '### Prerequisites\r\n\r\n-   Go 1.27.4 or a newer patch\r\n', module: '1.27.4', selected: 'go1.27.4', passes: true,
        message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'automatic toolchain switching', readme: prerequisites('-   Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.4',
        gotoolchain: 'auto', passes: false, message: 'go env GOTOOLCHAIN auto != local; CI must not switch toolchains'},
      // A version quoted outside the Prerequisites section must not satisfy the guard.
      {name: 'version outside Prerequisites is ignored', readme: `# Fixture\n\n- Go 9.9.9 or a newer patch\n\n${prerequisites('-   Go 1.27.4 or a newer patch')}`,
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'README and module mismatch', readme: prerequisites('-   Go 1.27.4 or a newer patch'), module: '1.27.3', selected: 'go1.27.3', passes: false,
        message: 'go.mod GoVersion 1.27.3 != documented minimum 1.27.4'},
      {name: 'go.mod requires a newer toolchain', readme: prerequisites('-   Go 1.27.4 or a newer patch'), module: '1.27.5', selected: 'go1.27.4', passes: false,
        listError: 'go: go.mod requires go >= 1.27.5 (running go 1.27.4; GOTOOLCHAIN=local)',
        message: 'go list -m -f {{.GoVersion}} failed: go: go.mod requires go >= 1.27.5 (running go 1.27.4; GOTOOLCHAIN=local)'},
      {name: 'separate toolchain override', readme: prerequisites('-   Go 1.27.4 or a newer patch'), module: '1.27.4', selected: 'go1.27.5', passes: false,
        message: 'selected toolchain go1.27.5 != required CI minimum go1.27.4'},
      {name: 'missing Prerequisites section', readme: '# Fixture without a prerequisite section\n', module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites section not found'},
      {name: 'README must be a regular file', readme: '', symlink: true, module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README.md must be a regular file'},
      {name: 'README size is bounded', readme: prerequisites('-   Go 1.27.4 or a newer patch'), oversize: true,
        module: '1.27.4', selected: 'go1.27.4', passes: false, message: 'README.md exceeds the 1 MiB size limit'},
      // A decoy section must not satisfy the guard while the real one is stale.
      {name: 'duplicate Prerequisites sections', readme: `### Prerequisites\n\n-   Go 9.9.9 or newer\n\n## Quick start\n\n${prerequisites('-   Go 1.27.4 or a newer patch')}`,
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README must contain exactly one Prerequisites section, found 2'},
      {name: 'Prerequisites without a Go declaration', readme: prerequisites('-   A recent Go release'), module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      {name: 'declaration without a version', readme: prerequisites('-   Go, a recent release'), module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must name exactly one Go version, found none'},
      {name: 'ambiguous prerequisite versions', readme: prerequisites('-   Go 1.27.4 or a newer patch\n-   Go 1.26.10 on older hosts'),
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: "README Prerequisites must name exactly one Go version, found ['1.26.10', '1.27.4']"},
      {name: 'prerelease prerequisite', readme: prerequisites('-   Go 1.27.4rc1 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites names a non-release Go version 1.27.4rc1'},
      {name: 'four-part prerequisite version', readme: prerequisites('-   Go 1.27.4.1 or a newer patch'), module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites names a non-release Go version 1.27.4.1'},
      // A deeper sub-heading belongs to the section; a peer heading ends it.
      {name: 'deeper sub-heading inside Prerequisites', readme: '### Prerequisites\n\n#### Linux packages\n\n-   Go 1.27.4 or a newer patch\n',
        module: '1.27.4', selected: 'go1.27.4', passes: true, message: 'Verified documented minimum Go toolchain: go1.27.4'},
      {name: 'same-level heading ends Prerequisites', readme: '### Prerequisites\n\n-   Install a recent Go release.\n\n### Compatibility\n\n-   Go 1.27.4 or a newer patch\n',
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
      // A level-1 heading also ends the section.
      {name: 'version after a level-1 heading is ignored', readme: '### Prerequisites\n\n-   A recent Go release\n\n# Compatibility\n\nTested with Go 1.27.4.\n',
        module: '1.27.4', selected: 'go1.27.4', passes: false,
        message: 'README Prerequisites must declare the Go minimum in a Go or Golang item'},
    ];
    const root = path.resolve(__dirname, '../..');
    const moduleSource = fs.readFileSync(path.join(root, 'go.mod'), 'utf8');
    const moduleVersion = moduleSource.match(/^go (\d+\.\d+\.\d+)$/m)?.[1];
    assert.ok(moduleVersion, 'repository go.mod must declare an exact Go version');
    // A newer toolchain pin would stop CI from exercising the documented
    // minimum, which the guard rejects in every job; fail here first.
    const toolchain = moduleSource.match(/^toolchain (go\d+\.\d+\.\d+)$/m)?.[1];
    assert.ok(!toolchain || toolchain === `go${moduleVersion}`,
      `go.mod toolchain ${toolchain} must keep CI on the documented minimum go${moduleVersion}`);
    const selected = toolchain ?? `go${moduleVersion}`;
    cases.push({name: 'repository README and go.mod', repository: true,
      module: moduleVersion, selected, passes: true,
      message: `Verified documented minimum Go toolchain: ${selected}`});
    for (const fixture of cases) {
      const cwd = fixture.repository ? root : directory;
      if (!fixture.repository) {
        const readmePath = path.join(directory, 'README.md');
        fs.rmSync(readmePath, {force: true});
        if (fixture.symlink) {
          const target = path.join(directory, 'README-target.md');
          fs.writeFileSync(target, prerequisites('-   Go 1.27.4 or a newer patch'));
          fs.symlinkSync(target, readmePath);
        } else {
          fs.writeFileSync(readmePath, fixture.readme);
          if (fixture.oversize) fs.truncateSync(readmePath, 1024 * 1024 + 1);
        }
        const shadowModule = path.join(directory, 're.py');
        fs.rmSync(shadowModule, {force: true});
        if (fixture.shadowModule) {
          fs.writeFileSync(shadowModule, "raise RuntimeError('checkout-local re.py was imported')\n");
        }
      }
      const result = spawnSync('bash', ['-c', script('Verify documented Go toolchain')], {
        cwd, encoding: 'utf8', env: {...process.env,
          PATH: bin + path.delimiter + process.env.PATH,
          FIXTURE_MODULE: fixture.module, FIXTURE_GOVERSION: fixture.selected,
          FIXTURE_GOTOOLCHAIN: fixture.gotoolchain ?? 'local',
          FIXTURE_GO_LIST_ERROR: fixture.listError ?? ''},
      });
      const output = result.stdout + result.stderr;
      assert.equal(result.status === 0, fixture.passes, `${fixture.name}: ${output}`);
      assert.ok(output.includes(fixture.message), `${fixture.name}: ${output}`);
      if (fixture.listError) assert.doesNotMatch(output, /Traceback/, `${fixture.name}: ${output}`);
    }
    const withoutPython = path.join(directory, 'without-python');
    fs.mkdirSync(withoutPython);
    const missingPython = spawnSync(realBash, ['-c', script('Verify documented Go toolchain')], {
      cwd: directory, encoding: 'utf8', env: {...process.env, PATH: withoutPython},
    });
    assert.equal(missingPython.status, 1, missingPython.stderr);
    assert.match(missingPython.stderr,
      /python3 is required for the documented Go toolchain check; install Python 3 on the runner./);
    assert.doesNotMatch(missingPython.stderr, /command not found|Traceback/);
    // An interpreter that cannot run -I code fails before the guard reads files.
    const withoutIsolation = path.join(directory, 'without-isolation');
    fs.mkdirSync(withoutIsolation);
    const python = path.join(withoutIsolation, 'python3');
    fs.writeFileSync(python, '#!/bin/sh\necho "Unknown option: -I" >&2\nexit 2\n');
    fs.chmodSync(python, 0o755);
    const noIsolation = spawnSync(realBash, ['-c', script('Verify documented Go toolchain')], {
      cwd: directory, encoding: 'utf8', env: {...process.env, PATH: withoutIsolation},
    });
    assert.equal(noIsolation.status, 1, noIsolation.stderr);
    assert.match(noIsolation.stderr,
      /python3 with safe -I support is required for isolated inline Python; install a Python 3 whose -I excludes the checkout and working directory from sys\.path\./);
    assert.doesNotMatch(noIsolation.stderr, /Traceback/);
    // Accepting -I and setting its flag is insufficient if the interpreter
    // leaves either protected location importable. Exercise each independently.
    const discoveredPython = spawnSync('python3', ['-I', '-c', 'import sys; print(sys.executable)'], {encoding: 'utf8'});
    assert.equal(discoveredPython.status, 0, discoveredPython.stderr);
    const realPython = discoveredPython.stdout.trim();
    assert.ok(realPython, 'the test interpreter must report its executable path');
    const unsafeIsolation = path.join(directory, 'unsafe-isolation');
    fs.mkdirSync(unsafeIsolation);
    const unsafePython = path.join(unsafeIsolation, 'python3');
    // Record the status Python exits with, so an interpreter path that fails
    // before Python starts (127) cannot look like the guard rejecting a run.
    fs.writeFileSync(unsafePython, `#!/bin/sh
if [ "$1" = "-I" ] && [ "$2" = "-c" ]; then
  code=$3
  shift 3
  "${realPython}" -I -c "import os,sys; sys.path.insert(0, os.environ['UNSAFE_PYTHON_PATH']); exec(sys.argv[1])" "$code" "$@" 2>>"\${SHIM_ERRORS}"
  status=$?
  printf '%s\\n' "$status" >> "\${SHIM_MARKER}"
  exit "$status"
fi
exit 1
`);
    fs.chmodSync(unsafePython, 0o755);
    for (const unsafePath of ['', fs.realpathSync(directory), path.join(directory, 'checkout')]) {
      const marker = path.join(directory, 'unsafe-marker');
      const errors = path.join(directory, 'unsafe-errors');
      fs.rmSync(marker, {force: true}); fs.rmSync(errors, {force: true});
      const unsafe = spawnSync(realBash, ['-c', script('Verify documented Go toolchain')], {
        cwd: directory, encoding: 'utf8', env: {...process.env, PATH: unsafeIsolation,
          GITHUB_WORKSPACE: path.join(directory, 'checkout'), UNSAFE_PYTHON_PATH: unsafePath,
          SHIM_MARKER: marker, SHIM_ERRORS: errors},
      });
      assert.equal(unsafe.status, 1, unsafe.stderr);
      assert.match(unsafe.stderr,
        /python3 with safe -I support is required for isolated inline Python; install a Python 3 whose -I excludes the checkout and working directory from sys\.path\./);
      assert.doesNotMatch(unsafe.stderr, /Traceback/);
      assert.equal(fs.readFileSync(marker, 'utf8').trim(), '1', 'the guard must run inside Python and exit 1');
      assert.match(fs.readFileSync(errors, 'utf8'),
        /python3 -I must exclude the checkout and working directory from sys\.path/,
        'the guard diagnostic must be the reason Python exits, not a syntax error');
    }
    // Optimization strips assert statements. Explicit sys.exit guards must
    // still reject an optimizing wrapper, whether or not it also drops -I.
    const optimizingIsolation = path.join(directory, 'optimizing-isolation');
    fs.mkdirSync(optimizingIsolation);
    const optimizingPython = path.join(optimizingIsolation, 'python3');
    fs.writeFileSync(optimizingPython, `#!/bin/sh
if [ "\${DROP_I:-0}" = 1 ] && [ "$1" = "-I" ]; then shift; fi
"${realPython}" -O "$@" 2>>"\${SHIM_ERRORS}"
status=$?
printf '%s\\n' "$status" >> "\${SHIM_MARKER}"
exit "$status"
`);
    fs.chmodSync(optimizingPython, 0o755);
    for (const dropIsolation of [false, true]) {
      const marker = path.join(directory, 'optimizing-marker');
      const errors = path.join(directory, 'optimizing-errors');
      fs.rmSync(marker, {force: true}); fs.rmSync(errors, {force: true});
      const optimized = spawnSync(realBash, ['-c', script('Verify documented Go toolchain')], {
        cwd: directory, encoding: 'utf8', env: {...process.env, PATH: optimizingIsolation,
          DROP_I: dropIsolation ? '1' : '0', SHIM_MARKER: marker, SHIM_ERRORS: errors},
      });
      assert.equal(optimized.status, 1, optimized.stderr);
      assert.match(optimized.stderr,
        /python3 with safe -I support is required for isolated inline Python; install a Python 3 whose -I excludes the checkout and working directory from sys\.path\./);
      assert.doesNotMatch(optimized.stderr, /Traceback/);
      assert.equal(fs.readFileSync(marker, 'utf8').trim(), '1', 'the guard must reject optimization inside Python');
      assert.match(fs.readFileSync(errors, 'utf8'), dropIsolation
        ? /run with python3 -I/
        : /python3 inline checks require optimization to be disabled/,
      'the guard diagnostic must be the reason Python exits, not a syntax error');
    }
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
test('workflow steps keep their keys and block scalars inside the sequence entry', () => {
  // Node has no built-in YAML parser, so check the block structure the parser
  // relies on: sibling keys stay under the `- name:` entry and a `run: |`
  // body stays deeper than its key. This catches a dedented key or script.
  assert.doesNotMatch(source, /^\t/m, 'workflow indentation must use spaces');
  const lines = source.split('\n');
  let steps = 0;
  for (let index = 0; index < lines.length; index++) {
    const entry = lines[index].match(/^( *)- (?:name|uses|run):/);
    if (!entry) continue;
    steps += 1;
    const indent = entry[1].length;
    for (let cursor = index + 1; cursor < lines.length; cursor++) {
      const line = lines[cursor];
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const leading = line.length - line.trimStart().length;
      if (leading < indent) break; // the sequence ended
      if (leading === indent) {
        assert.match(line.slice(indent), /^- /,
          `line ${cursor + 1} must start the next step instead of dedenting a key`);
        break;
      }
    }
  }
  assert.ok(steps > 20, `expected the workflow steps, saw ${steps}`);
  for (const match of source.matchAll(/^( *)run: \|$/gm)) {
    const keyIndent = match[1].length;
    const body = source.slice(match.index + match[0].length + 1).split('\n');
    const first = body.find(line => line.trim());
    assert.ok(first, 'run block must not be empty');
    const bodyIndent = first.length - first.trimStart().length;
    assert.ok(bodyIndent > keyIndent, 'run block body must be indented below its key');
    for (const line of body) {
      if (!line.trim()) continue;
      const leading = line.length - line.trimStart().length;
      if (leading <= keyIndent) break; // the block ended
      assert.ok(leading >= bodyIndent,
        `run block line ${JSON.stringify(line)} must keep the block indentation`);
    }
  }
});
test('trusted events pin weekly to charming-speedle-2, build/nightly/regression to Linux and lint/test to any Speedle runner', () => {
  const push = context('push'), dispatch = context('workflow_dispatch');
  push.event = {sender: {type: 'User'}}; dispatch.event = {sender: {type: 'User'}};
  const merged = context('push'); merged.ref = 'refs/heads/master'; merged.event = {sender: {type: 'Bot'}};
  const botPR = context('pull_request'); botPR.event.pull_request.user.type = 'Bot';
  const botPush = context('push'); botPush.event.sender.type = 'Bot';
  const botTag = context('push'); botTag.event.sender.type = 'Bot'; botTag.ref = 'refs/tags/release';
  const scheduled = context('schedule'); scheduled.ref = 'refs/heads/master'; scheduled.event = {};
  for (const github of [push, dispatch, context('pull_request'), merged, botPR, botPush, botTag, scheduled]) {
    for (const mode of allModes) assert.deepEqual(route(github, {mode}), routeFor(mode), mode);
  }
});
test('forks, missing metadata, copied repositories and off-master schedules stay hosted regardless of inputs', () => {
  const missing = context('pull_request'); missing.event.pull_request.head.repo = null;
  const forkBot = context('pull_request', 'outsider/speedle-plus'); forkBot.event.pull_request.user.type = 'Bot';
  const unknownAuthor = context('pull_request'); delete unknownAuthor.event.pull_request.user;
  const missingSender = context('push'); missingSender.event = {};
  const foreignMaster = context('push', 'outsider/speedle-plus', 'outsider/speedle-plus');
  foreignMaster.ref = 'refs/heads/master'; foreignMaster.event = {sender: {type: 'Bot'}};
  const branchSchedule = context('schedule'); branchSchedule.event = {};
  const foreignSchedule = context('schedule', 'outsider/speedle-plus', 'outsider/speedle-plus'); foreignSchedule.ref = 'refs/heads/master';
  const cases = [context('pull_request', 'outsider/speedle-plus'), missing,
    {repository, event_name: 'pull_request', event: {}}, {repository, event_name: 'pull_request', event: {pull_request: {}}},
    context('pull_request_target'), context('issue_comment'), context('unknown'),
    context('push', 'outsider/speedle-plus', 'outsider/speedle-plus'),
    context('workflow_dispatch', 'outsider/speedle-plus', 'outsider/speedle-plus'), context('push', undefined, ''),
    forkBot, unknownAuthor, missingSender, foreignMaster, branchSchedule, foreignSchedule];
  for (const github of cases) {
    for (const inputs of [...allModes.map(mode => ({mode})), {mode: 'self-hosted', ref: 'master'}]) {
      assert.equal(route(github, inputs), 'ubuntu-latest', JSON.stringify([github, inputs]));
    }
  }
});
test('identity check accepts the Speedle runners for the tasks each may run', () => {
  const runners = [['charming-speedle', 'Linux', 'X64'], ['charming-speedle-2', 'Linux', 'X64'], ['donkey-speedle', 'Linux', 'X64'], ['fiona-speedle', 'macOS', 'ARM64'],
    ['fiona', 'macOS', 'ARM64'], ['fiona', 'Linux', 'X64'], ['fiona-speedle', 'Linux', 'X64'], ['charming-speedle', 'macOS', 'ARM64'], ['donkey-speedle', 'macOS', 'ARM64'],
    ['charming-speedle-2', 'Linux', 'ARM64'], ['charming-speedle-2', 'macOS', 'X64'], ['unexpected-host', 'Linux', 'X64']];
  for (const [RUNNER_NAME, RUNNER_OS, RUNNER_ARCH] of runners) {
    for (const CI_TASK of allModes) {
      const result = spawnSync('bash', ['-c', script('Verify self-hosted runner identity')], {
        encoding: 'utf8', env: {...process.env, RUNNER_NAME, RUNNER_OS, RUNNER_ARCH, CI_TASK},
      });
      const host = `${RUNNER_NAME}/${RUNNER_OS}/${RUNNER_ARCH}`;
      const allowed = CI_TASK === 'weekly' ? host === 'charming-speedle-2/Linux/X64' :
        ['charming-speedle-2/Linux/X64', 'donkey-speedle/Linux/X64'].includes(host) ||
        (host === 'fiona/macOS/ARM64' && !linuxModes.includes(CI_TASK));
      assert.equal(result.status === 0, allowed, `${host}/${CI_TASK}: ${result.stderr}`);
      if (linuxModes.includes(CI_TASK) && host === 'fiona/macOS/ARM64') {
        assert.equal(result.status, 1, `${host}/${CI_TASK}`);
        assert.match(result.stderr, new RegExp(`Task ${CI_TASK} needs a Linux runner\\.`));
      }
      // Even an approved runner with the same platform must fail the weekly guard.
      if (CI_TASK === 'weekly' && ['donkey-speedle/Linux/X64', 'fiona/macOS/ARM64'].includes(host)) {
        assert.equal(result.status, 1, host);
        assert.match(result.stderr, /requires charming-speedle-2 on Linux X64/, host);
      }
    }
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-runner-python-'));
  try {
    // Let the identity check reach its Python preflight without providing it.
    const git = path.join(directory, 'git');
    fs.writeFileSync(git, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(git, 0o755);
    const environment = {...process.env, PATH: directory,
      RUNNER_NAME: 'charming-speedle-2', RUNNER_OS: 'Linux', RUNNER_ARCH: 'X64', CI_TASK: 'lint'};
    const result = spawnSync(realBash, ['-c', script('Verify self-hosted runner identity')], {encoding: 'utf8', env: environment});
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr,
      /python3 is required on self-hosted runners; install Python 3 before running this workflow./);
    assert.doesNotMatch(result.stderr, /command not found/);
    // An interpreter that rejects -I fails closed with the preflight message.
    const python = path.join(directory, 'python3');
    fs.writeFileSync(python, '#!/bin/sh\necho "Unknown option: -I" >&2\nexit 2\n');
    fs.chmodSync(python, 0o755);
    const oldPython = spawnSync(realBash, ['-c', script('Verify self-hosted runner identity')], {encoding: 'utf8', env: environment});
    assert.equal(oldPython.status, 1, oldPython.stderr);
    assert.match(oldPython.stderr,
      /python3 with safe -I support is required for isolated inline Python; install a Python 3 whose -I excludes the checkout and working directory from sys\.path\./);
    assert.doesNotMatch(oldPython.stderr, /command not found|Traceback/);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
test('task validation permits only exact enum values and treats shell metacharacters as data', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-worker-input-'));
  try {
    const marker = path.join(directory, 'injected');
    for (const mode of allModes) {
      const result = spawnSync('bash', ['-c', script('Validate CI task')], {encoding: 'utf8', env: {...process.env, CI_TASK: mode}});
      assert.equal(result.status, 0, result.stderr);
    }
    for (const mode of ['', 'Lint', 'gate', 'nightly ', `lint; touch ${marker}`, `$(touch ${marker})`, `test\n$(touch ${marker})`]) {
      const result = spawnSync('bash', ['-c', script('Validate CI task')], {encoding: 'utf8', env: {...process.env, CI_TASK: mode}});
      assert.notEqual(result.status, 0); assert.equal(fs.existsSync(marker), false);
    }
    assert.ok(source.indexOf('Validate CI task') < source.indexOf('Checkout code'));
    assert.doesNotMatch(script('Validate CI task'), /\$\{\{/);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
test('build caches the locked browser and makes the axe contrast gate mandatory', () => {
  const cache = step('Cache Playwright browsers');
  assert.match(cache, /if: inputs\.mode == 'build'/);
  assert.match(cache, /uses: actions\/cache@[a-f0-9]{40} # v6\.1\.0/);
  assert.match(cache, /path: ~\/\.cache\/ms-playwright/);
  assert.match(cache, /key: \$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-playwright-\$\{\{ hashFiles\('website\/playground-engine\/package-lock\.json'\) \}\}/);
  assert.doesNotMatch(cache, /restore-keys/);
  assert.ok(source.indexOf('Cache Playwright browsers') < source.indexOf('Install browser contrast dependencies'));
  const install = step('Install browser contrast dependencies');
  assert.match(install, /npm --prefix website\/playground-engine ci --ignore-scripts/);
  assert.match(install, /node_modules\/\.bin\/playwright install chromium/);
  assert.doesNotMatch(install, /--with-deps|apt-get|sudo/);
  assert.match(install, /if: inputs\.mode == 'build'/);
  assert.ok(source.indexOf('Install browser contrast dependencies') < source.indexOf('Verify Playground release'));
  const verify = fs.readFileSync(path.resolve(__dirname, '../../website/playground-engine/verify.sh'), 'utf8');
  assert.match(verify, /^if ! node -e "require\.resolve\('playwright',\{paths:\['website\/playground-engine'\]\}\);require\.resolve\('axe-core',\{paths:\['website\/playground-engine'\]\}\)" 2>\/dev\/null; then$/m);
  assert.match(verify, /npm --prefix website\/playground-engine ci --ignore-scripts/);
  assert.match(verify, /node_modules\/\.bin\/playwright install chromium/);
  assert.doesNotMatch(verify, /--with-deps|apt-get|sudo/);
  assert.match(verify, /^node website\/playground-engine\/a11y-smoke\.cjs$/m);
  assert.doesNotMatch(verify, /SKIP browser axe contrast/);
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../website/playground-engine/package-lock.json'), 'utf8'));
  assert.deepEqual(manifest.packages[''].devDependencies, {'axe-core': '4.14.0', 'playwright': '1.65.0'});
  for (const name of ['axe-core', 'playwright', 'playwright-core']) {
    assert.ok(manifest.packages[`node_modules/${name}`].integrity, `${name} is integrity pinned`);
  }
});
function testEnvironment(mode) {
  const block = step(mode === 'quick' ? 'Test changed packages without integration services' : 'Run Go tests').split('        env:\n')[1]?.split('        run:', 1)[0];
  assert.ok(block, 'Missing sanitized test environment');
  const env = {};
  for (const line of block.trimEnd().split('\n')) {
    if (line.trim().startsWith('#')) continue;
    const match = line.match(/^          ([A-Z_]+): (.*)$/); assert.ok(match, `Unexpected environment entry ${line}`);
    env[match[1]] = match[2] === "''" ? '' : match[2].replace('${{ inputs.mode }}', mode);
  }
  return env;
}
const cleanKeys = ['SP_APP_NAME', 'PMS_ADMIN_TOKEN', 'ADS_ADMIN_TOKEN', 'CA_LOCATION', 'CERT_LOCATION', 'KEY_LOCATION'];
test('test environment neutralizes inherited CLI names, tokens, certificates and remote service endpoints', () => {
  for (const mode of testModes) {
    const env = testEnvironment(mode);
    assert.equal(env.CI_TASK, mode); assert.equal(env.RESULTS_DIR, 'test-results');
    for (const key of cleanKeys) assert.equal(env[key], '', key);
    assert.equal(env.PMS_ENDPOINT, 'http://127.0.0.1:6733'); assert.equal(env.ADS_ENDPOINT, 'http://127.0.0.1:6734');
  }
  assert.doesNotMatch(source, /^\s+(?:export )?(?:HOME|home|CODEX_HOME)=|^\s+(?:HOME|home|CODEX_HOME):/m);
  assert.match(step('Run Go tests'), /if: inputs.mode == 'test' \|\| inputs.mode == 'nightly' \|\| inputs.mode == 'weekly' \|\| inputs.mode == 'regression'$/m);
  assert.match(step('Upload scheduled test results'), /inputs.mode == 'regression'/);
});

test('merge gate runs real wasm regressions and rejects HTTP/TLS dependencies', () => {
  const setup = step('Setup Node for js/wasm tests');
  assert.match(setup, /if: inputs\.mode == 'test'/);
  assert.match(setup, /uses: actions\/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6/);
  assert.match(setup, /node-version: '22'/);
  assert.match(setup, /package-manager-cache: false/);
  const wasm = step('Run js/wasm regression tests');
  assert.match(wasm, /if: inputs\.mode == 'test'/);
  assert.match(wasm, /GOOS=js GOARCH=wasm/);
  assert.match(wasm, /go test -count=1 -exec="\$\{wasm_exec\}" \.\/pkg\/eval\/wasmtest \.\/pkg\/assertion\/config/);
  assert.match(wasm, /bash scripts\/ci\/check-wasm-dependencies\.sh/);
  const guard = fs.readFileSync(path.resolve(__dirname, '../../scripts/ci/check-wasm-dependencies.sh'), 'utf8');
  assert.match(guard, /go list -deps/);
  for (const dependency of ['net/http', 'crypto/tls', 'crypto/x509', 'github.com/teramoby/speedle-plus/pkg/assertion']) {
    assert.ok(guard.includes(dependency), dependency);
  }
});

// Run the worker step and scripts/ci/run-go-tests.sh against stub go,
// python3 and node that record their calls and exit with fixture statuses.
const repoRoot = path.resolve(__dirname, '../..');
const latestToolchain = 'go1.27.5';
const recorded = ['STORE_TYPE', 'SPEEDLE_CLI_COVERPROFILE', 'GOTOOLCHAIN', 'RESULTS_DIR', ...cleanKeys, 'PMS_ENDPOINT', 'ADS_ENDPOINT', 'GOPATH'];
function runSuite(mode, {listExit = 0, failMatching = '', mysqlOnly = false, docker = 'reachable', runner = {}} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-worker-go-'));
  try {
    const calls = path.join(directory, 'calls.jsonl');
    const stub = tool => `#!${process.execPath}
const fs=require('node:fs');const a=process.argv.slice(2);
if(${JSON.stringify(tool)}==='bash'&&!String(a[0]).startsWith('scripts/ci/validate-')){const r=require('node:child_process').spawnSync(process.env.FIXTURE_REAL_BASH,a,{stdio:'inherit'});process.exit(r.status===null?1:r.status)}
if(${JSON.stringify(tool)}==='go'&&a[0]==='env'){console.log(a[1]==='CC'?'true':a[1]==='GOVERSION'?'go1.27.4':process.env.FIXTURE_GOPATH);process.exit(0)}
if(${JSON.stringify(tool)}==='docker')process.exit(process.env.FIXTURE_DOCKER==='reachable'?0:1)
if(${JSON.stringify(tool)}==='id'){console.log(a[0]==='-un'?'runner':process.env.FIXTURE_DOCKER==='group'?'runner docker':'runner');process.exit(0)}
if(${JSON.stringify(tool)}==='go'&&a[0]==='list'){console.log('example.invalid/pkg/a\\nexample.invalid/pkg/store/mongodb\\nexample.invalid/samples/x\\nexample.invalid/pkg/svcs/adsgrpc/pb');process.exit(Number(process.env.FIXTURE_LIST_EXIT))}
fs.appendFileSync(process.env.FIXTURE_CALLS,JSON.stringify({tool:${JSON.stringify(tool)},args:a,env:Object.fromEntries(${JSON.stringify(recorded)}.map(k=>[k,process.env[k]]))})+'\\n');
if(${JSON.stringify(tool)}==='python3'&&a.includes('-c')&&a.join(' ').includes('print("mysql_only=%d"')){const inputs=JSON.parse(process.env.FIXTURE_TRIAL_INPUTS||'{}');const t=v=>v===true||v==='true';console.log('mysql_only='+(t(inputs.mysql_only)?1:0));console.log('stores_only='+(t(inputs.stores_only)?1:0));process.exit(0)}
const fail=process.env.FIXTURE_FAIL;process.exit(fail&&a.join(' ').includes(fail)?7:0);\n`;
    for (const tool of ['go', 'python3', 'node', 'flock', 'docker', 'id', 'sg', 'bash']) {
      fs.writeFileSync(path.join(directory, tool), stub(tool)); fs.chmodSync(path.join(directory, tool), 0o755);
    }
    const inherited = Object.fromEntries(cleanKeys.map(key => [key, 'fixture-inherited-value']));
    const work = path.join(directory, 'work'); fs.mkdirSync(work);
    const event = path.join(directory, 'event.json');
    fs.writeFileSync(event, JSON.stringify({inputs: {mysql_only: mysqlOnly}}));
    const result = spawnSync('bash', ['-c', script('Run Go tests')], {cwd: repoRoot, encoding: 'utf8', env: {
      ...process.env, ...inherited, GOPATH: '/fixture-inherited-gopath',
      PMS_ENDPOINT: 'https://fixture.invalid/pms', ADS_ENDPOINT: 'https://fixture.invalid/ads', ...testEnvironment(mode),
      RESULTS_DIR: path.join(work, 'results'), DOCKER_CONFIG: path.join(directory, 'docker-config'),
      ...runner, GITHUB_EVENT_NAME: mysqlOnly ? 'workflow_dispatch' : 'push', GITHUB_EVENT_PATH: event,
      PATH: `${directory}${path.delimiter}${process.env.PATH}`, FIXTURE_CALLS: calls,
      FIXTURE_TRIAL_INPUTS: JSON.stringify({mysql_only: mysqlOnly}),
      FIXTURE_GOPATH: directory, FIXTURE_LIST_EXIT: String(listExit), FIXTURE_FAIL: failMatching, FIXTURE_DOCKER: docker, FIXTURE_REAL_BASH: realBash,
    }});
    const records = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(r => !(r.tool === 'python3' && r.args[0] === '-I' && r.args[1] === '-')) : [];
    const checks = fs.existsSync(path.join(work, 'results', 'checks.txt')) ? fs.readFileSync(path.join(work, 'results', 'checks.txt'), 'utf8') : '';
    return {result, records, checks, directory};
  } finally {fs.rmSync(directory, {recursive: true, force: true}); fs.rmSync(path.join(repoRoot, 'coverage.out'), {force: true});}
}
const goTests = records => records.filter(r => r.tool === 'go' && r.args[0] === 'test');
test('gate runs every package once, only store-dependent packages again with etcd, then the coverage gate', () => {
  const {result, records: allRecords} = runSuite('test'); assert.equal(result.status, 0, result.stderr);
  const conditionReports = allRecords.filter(r => r.tool === 'python3' &&
    ((r.args[0] === '-I' && r.args[1] === 'scripts/ci/condition-conformance-report.py') || r.args.includes('test_condition_conformance_report.py')));
  // Check condition auditing separately from the existing documentation calls.
  const records = allRecords.filter(r => !conditionReports.includes(r));
  const [file, etcd] = goTests(records);
  assert.deepEqual(file.args.slice(0, 3), ['test', '-p', '1']);
  assert.equal(file.env.STORE_TYPE, 'file'); assert.ok(file.args.includes('example.invalid/pkg/a'));
  assert.ok(!file.args.some(a => a.includes('mongodb') || a.includes('samples') || a.endsWith('/pb')),
    'MongoDB, samples and generated protobuf packages are not gated');
  assert.equal(file.env.SPEEDLE_CLI_COVERPROFILE, path.join(repoRoot, 'coverage-cli.out'));
  assert.equal(etcd.env.SPEEDLE_CLI_COVERPROFILE, undefined);
  assert.equal(etcd.env.STORE_TYPE, 'etcd'); assert.deepEqual(etcd.args.slice(-2), ['./pkg/eval', './cmd/spctl/command']);
  assert.equal(goTests(records).length, 5);
  const [coverage, matrix, docs] = goTests(records).slice(2);
  for (const record of [coverage, matrix]) {
    assert.equal(record.env.STORE_TYPE, 'file');
    assert.deepEqual(record.args.slice(0, 7), ['test', '-p', '1', '-count=1', '-timeout', '300s',
      record === coverage ? '-coverpkg=./pkg/eval/condition,./pkg/eval/function,./pkg/condexpr' : '-v']);
  }
  const profile = coverage.args.find(a => a.startsWith('-coverprofile=')).slice('-coverprofile='.length);
  assert.deepEqual(coverage.args.slice(-3), ['./pkg/eval/...', './pkg/svcs/adsrest/...', './pkg/condexpr']);
  assert.deepEqual(matrix.args.slice(-3), ['./pkg/eval', '-run', '^TestConditionConformanceMatrix$']);
  assert.deepEqual(docs.args, ['test', '-count=1', './website/tests/docscheck']);
  assert.deepEqual(conditionReports.map(r => r.args), [
    ['-I', 'scripts/ci/condition-conformance-report.py', '--go-version', 'go1.27.4', profile, profile.replace(/coverage\.out$/, 'matrix.log')],
    ['-I', '-m', 'unittest', 'discover', '-s', 'scripts/tests', '-p', 'test_condition_conformance_report.py'],
  ]);
  const gate = records.find(r => r.tool === 'python3');
  assert.deepEqual(gate.args.slice(0, 7),
    ['-I', 'scripts/ci/coverage.py', 'coverage.out', '--merge', 'coverage-cli.out', '--min-file', 'scripts/ci/coverage-min.txt']);
  assert.deepEqual(records.filter(r => r.tool === 'python3').slice(1).map(r => r.args), [
    ['-I', 'website/tests/check_quick_start.py', '--toolchain', 'go1.27.4'],
    ['-I', 'website/tests/check_embedded.py', '--toolchain', latestToolchain, '--candidate'],
    ['-I', 'website/tests/check_docs.py'],
  ]);
  for (const record of allRecords) {
    for (const key of cleanKeys) assert.equal(record.env[key], '', key);
    assert.equal(record.env.PMS_ENDPOINT, 'http://127.0.0.1:6733'); assert.equal(record.env.ADS_ENDPOINT, 'http://127.0.0.1:6734');
  }
});
test('a failed condition test, matrix, coverage audit or reporter regression blocks the gate', () => {
  for (const failure of ['-coverpkg=./pkg/eval/condition', '^TestConditionConformanceMatrix$',
    'scripts/ci/condition-conformance-report.py', 'test_condition_conformance_report.py']) {
    const {result, records} = runSuite('test', {failMatching: failure});
    assert.equal(result.status, 7, failure);
    assert.ok(records.some(r => r.args.some(arg => arg.includes(failure))), failure);
    assert.ok(!records.some(r => r.args.includes('website/tests/check_quick_start.py')),
      'the failing condition audit stops before documentation checks');
  }
});
test('a failure in either executable guide blocks the merge-gating test job', () => {
  for (const guide of ['check_quick_start.py', 'check_embedded.py', 'check_docs.py', './website/tests/docscheck']) {
    const {result, records} = runSuite('test', {failMatching: guide});
    assert.equal(result.status, 7, guide);
    assert.ok(records.some(r => r.args.some(arg => arg.endsWith(guide))));
  }
});
test('gate preserves the failing status and stops before the coverage gate', () => {
  const {result, records} = runSuite('test', {failMatching: 'example.invalid/pkg/a'});
  assert.equal(result.status, 7); assert.equal(records.filter(r => r.tool === 'python3').length, 0);
});
test('package discovery failure cannot turn a partial package list into a green test run', () => {
  // nightly lists no packages: the shared regression engine tests ./...
  for (const mode of ['test', 'weekly']) {
    const {result, records} = runSuite(mode, {listExit: 17});
    assert.notEqual(result.status, 0, mode); assert.equal(goTests(records).length, 0, mode);
  }
});
test('nightly checks the isolated interpreter before interpreting trial inputs', () => {
  // A guard failure inside the mysql_only/stores_only conditions would look
  // like a false input and silently run the full nightly, so the standalone
  // preflight must stop the run before any suite starts.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-nightly-guard-'));
  try {
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(bin);
    const python = path.join(bin, 'python3');
    fs.writeFileSync(python, '#!/bin/sh\nexit 2\n');
    fs.chmodSync(python, 0o755);
    const result = spawnSync(realBash, [path.join(repoRoot, 'scripts/ci/run-go-tests.sh'), 'nightly'], {
      encoding: 'utf8', env: {...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        DOCKER_CONFIG: path.join(directory, 'docker-config'),
        RESULTS_DIR: path.join(directory, 'results')},
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr,
      /python3 with safe -I support is required for isolated inline Python; install a Python 3 whose -I excludes the checkout and working directory from sys\.path\./);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
test('nightly distinguishes a missing interpreter from unsafe -I support', () => {
  // A runner without python3 must say so, not send the operator looking for a
  // different -I problem.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-nightly-python-'));
  try {
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(bin);
    for (const tool of ['dirname', 'mkdir', 'uname']) {
      const found = spawnSync('sh', ['-c', `command -v ${tool}`], {encoding: 'utf8'}).stdout.trim();
      fs.symlinkSync(fs.realpathSync(found), path.join(bin, tool));
    }
    const result = spawnSync(realBash, [path.join(repoRoot, 'scripts/ci/run-go-tests.sh'), 'nightly'], {
      encoding: 'utf8', env: {...process.env,
        PATH: bin,
        DOCKER_CONFIG: path.join(directory, 'docker-config'),
        RESULTS_DIR: path.join(directory, 'results')},
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr,
      /python3 is required on self-hosted runners; install Python 3 before running this workflow\./);
    assert.doesNotMatch(result.stderr, /safe -I support/);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
test('nightly refuses a dispatch whose event payload is missing', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-nightly-event-'));
  try {
    const result = spawnSync(realBash, [path.join(repoRoot, 'scripts/ci/run-go-tests.sh'), 'nightly'], {
      encoding: 'utf8', env: {...process.env,
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_EVENT_PATH: path.join(directory, 'missing.json'),
        DOCKER_CONFIG: path.join(directory, 'docker-config'),
        RESULTS_DIR: path.join(directory, 'results')},
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /the workflow_dispatch event payload could not be read/);
  } finally {fs.rmSync(directory, {recursive: true, force: true});}
});
test('official nightly refuses hosted and non-charming machines before running the suite', () => {
  const charming = {
    GITHUB_WORKFLOW_REF: 'teramoby/speedle-plus/.github/workflows/nightly.yml@refs/heads/master',
    RUNNER_ENVIRONMENT: 'self-hosted', RUNNER_NAME: 'charming-speedle-2', RUNNER_OS: 'Linux', RUNNER_ARCH: 'X64',
  };
  for (const mismatch of [{RUNNER_ENVIRONMENT: 'github-hosted'}, {RUNNER_NAME: 'donkey-speedle'},
    {RUNNER_NAME: ''}, {RUNNER_OS: 'macOS'}, {RUNNER_ARCH: 'ARM64'}]) {
    const {result, checks} = runSuite('nightly', {runner: {...charming, ...mismatch}});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Nightly requires self-hosted charming-speedle-2/);
    assert.equal(checks, '');
  }
  const allowed = runSuite('nightly', {runner: charming});
  assert.equal(allowed.result.status, 0, allowed.result.stderr);
  assert.match(allowed.checks, /^file-full=0:/m);
});
test('nightly runs every suite even after a failure, records checks and fails at the end', () => {
  const {result, records, checks} = runSuite('nightly', {failMatching: latestToolchain});
  assert.equal(result.status, 1);
  assert.equal(goTests(records).length, 0, 'every backend runs through the shared regression engine');
  const file = records.find(r => r.tool === 'python3' && r.args[0] === '-I' && r.args[1] === 'scripts/ci/run-store-tests.py');
  assert.equal(file.env.STORE_TYPE, 'file'); assert.ok(file.env.RESULTS_DIR.endsWith('results'));
  for (const launcher of ['scripts/ci/validate-etcd.sh', 'scripts/ci/validate-mongodb.sh']) {
    assert.ok(records.some(r => r.tool === 'bash' && r.args[0] === launcher), launcher);
  }
  for (const backend of ['file', 'etcd', 'mysql', 'mongodb']) assert.match(checks, new RegExp(`^${backend}-full=0:${backend}-full\\.log$`, 'm'));
  // The quick start runs on the declared minimum and on the latest release.
  const quickStarts = records.filter(r => r.tool === 'python3' && r.args.includes('website/tests/check_quick_start.py'));
  assert.ok(quickStarts.some(r => r.args.includes('go1.26.0')), 'quick start runs on the declared minimum');
  assert.ok(quickStarts.some(r => r.args.includes(latestToolchain)), 'quick start runs on the latest release');
  assert.match(checks, /^quick-start-go1\.26\.0=0:/m);
  assert.ok(checks.includes(`quick-start-${latestToolchain}=7:`));
  const govulncheck = records.find(r => r.tool === 'go' && r.args.includes('golang.org/x/vuln/cmd/govulncheck@v1.9.0'));
  assert.ok(govulncheck, 'govulncheck runs in the nightly');
  assert.equal(govulncheck.env.GOTOOLCHAIN, latestToolchain, 'govulncheck runs on the latest toolchain');
  for (const workflow of ['release', 'image-smoke']) {
    const yaml = fs.readFileSync(path.join(repoRoot, '.github/workflows', `${workflow}.yml`), 'utf8');
    const version = yaml.match(/^ +go-version: '([0-9.]+)'$/m);
    assert.ok(version, `${workflow} pins a Go release`);
    assert.equal(`go${version[1]}`, govulncheck.env.GOTOOLCHAIN, `${workflow} builds with the scanned toolchain`);
  }
  assert.match(checks, /mysql-full=0:mysql-full\.log/);
  assert.match(checks, /^etcd-docs=0:etcd-docs\.log$/m);
  assert.match(checks, /^mongodb-docs=0:mongodb-docs\.log$/m);
  assert.match(checks, /govulncheck=0:govulncheck\.log/); assert.match(checks, /ci-script-tests=0:/);
});
test('post-merge regression runs every package with the file store and the guides, to the end', () => {
  const {result, records, checks} = runSuite('regression', {failMatching: 'check_embedded.py'});
  assert.equal(result.status, 1, 'a failed guide fails the run at the end');
  const tests = goTests(records);
  assert.equal(tests.length, 2);
  const [file, docs] = tests;
  assert.equal(file.env.STORE_TYPE, 'file');
  for (const flag of ['-race', '-json', '-p']) assert.ok(file.args.includes(flag), flag);
  assert.ok(file.args.includes('example.invalid/pkg/a'));
  assert.ok(!file.args.some(a => a.includes('mongodb') || a.includes('samples') || a.endsWith('/pb')));
  assert.deepEqual(docs.args, ['test', '-count=1', './website/tests/docscheck']);
  assert.ok(!records.some(r => r.env.STORE_TYPE === 'etcd'), 'no etcd run');
  assert.ok(!records.some(r => r.args.some(a => /mysql|govulncheck|staticcheck|coverage\.py/.test(a))));
  for (const name of ['quick-start=0', 'embedded=7', 'docs-contract=0', 'docs=0']) assert.match(checks, new RegExp(`^${name}:`, 'm'));
  assert.equal(runSuite('regression').result.status, 0);
});
test('manual MySQL trial runs the full database suite and CI checks without the other backends', () => {
  const {result, records, checks} = runSuite('nightly', {mysqlOnly: true, failMatching: 'run-mysql-tests.py'});
  assert.equal(result.status, 1);
  assert.equal(goTests(records).length, 0);
  assert.match(checks, /mysql-full=7:mysql-full\.log/);
  assert.match(checks, /ci-script-tests=0:ci-script-tests\.log/);
  assert.doesNotMatch(checks, /etcd-docs|mongodb-docs|file-full|etcd-full|mongodb-full/);
  assert.ok(records.some(r => r.args.includes('scripts/ci/run-mysql-tests.py')));
});
test('Docker guide checks use the account docker group the runner process lacks', () => {
  const guides = ['website/tests/check_etcd.py', 'website/tests/check_mongodb.py'];
  const direct = runSuite('nightly');
  assert.equal(direct.result.status, 0, direct.result.stderr);
  for (const guide of guides) assert.ok(direct.records.some(r => r.tool === 'python3' && r.args[0] === '-I' && r.args[1] === guide), guide);
  assert.ok(!direct.records.some(r => r.tool === 'sg'));
  const {result, records, checks} = runSuite('nightly', {docker: 'group'});
  assert.equal(result.status, 0, result.stderr);
  for (const guide of guides) {
    assert.ok(records.some(r => r.tool === 'sg' && r.args[0] === 'docker' && r.args[1] === '-c' && r.args[2] === `python3 -I ${guide} `), guide);
    assert.ok(!records.some(r => r.tool === 'python3' && r.args[0] === '-I' && r.args[1] === guide), guide);
  }
  assert.match(checks, /^etcd-docs=0:etcd-docs\.log$/m); assert.match(checks, /^mongodb-docs=0:mongodb-docs\.log$/m);
  const none = runSuite('nightly', {docker: 'none'});
  assert.ok(!none.records.some(r => r.tool === 'sg'), 'without the docker group, the guide runs and reports its own error');
});
test('weekly tests the current supported Go release, compares benchmarks with the baseline and runs staticcheck', () => {
  const {result, records, checks} = runSuite('weekly'); assert.equal(result.status, 0, result.stderr);
  assert.equal(goTests(records)[0].env.GOTOOLCHAIN, latestToolchain);
  assert.ok(goTests(records).some(r => r.args.includes('feature_stress') && r.args.includes('^TestFeatureLargePolicyRoleSets$')));
  const bench = records.find(r => r.tool === 'python3' && r.args[0] === '-I' && r.args[1] === 'scripts/ci/benchmark.py');
  assert.ok(bench, 'the benchmark comparison runs');
  assert.equal(bench.args[2], '--results');
  assert.equal(bench.env.GOTOOLCHAIN, latestToolchain, 'the benchmark measures the latest toolchain');
  const staticcheck = records.find(r => r.tool === 'go' && r.args.some(a => a.includes('staticcheck@v0.8.2')));
  assert.ok(staticcheck, 'staticcheck runs in the weekly job');
  assert.equal(staticcheck.env.GOTOOLCHAIN, latestToolchain, 'staticcheck runs on the latest toolchain');
  assert.match(checks, /^performance=0:performance\.log$/m);
  assert.match(checks, /^staticcheck=0:staticcheck\.log$/m);
  // A performance regression fails the weekly run but not the checks after it.
  const slow = runSuite('weekly', {failMatching: 'benchmark.py'});
  assert.equal(slow.result.status, 1);
  assert.match(slow.checks, /^performance=7:performance\.log$/m);
  assert.match(slow.checks, /^staticcheck=0:staticcheck\.log$/m);
});

function listen(host = '127.0.0.1', handler) {
  const server = net.createServer(handler);
  return new Promise((resolve, reject) => {server.once('error', reject); server.listen({host, port: 0, ipv6Only: host === '::1'}, () => resolve(server));});
}
const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
async function freePorts(excluded = []) {
  const servers = [];
  try {
    while (servers.length < 5) {
      const server = await listen();
      if (excluded.includes(server.address().port)) await close(server); else servers.push(server);
    }
    return servers.map(server => server.address().port);
  } finally {await Promise.all(servers.map(close));}
}
function guard(ports) {
  const selected = step('Run Go tests');
  assert.match(selected, /flock -w 7200 9/);
  const body = script('Run Go tests').match(/python3 -I - <<'PYTHON'\n([\s\S]+?)\nPYTHON/)?.[1];
  assert.ok(body); assert.equal((body.match(/for port in \(2379, 2380, 27017, 6733, 6734\):/g) || []).length, 1);
  assert.equal(new Set(ports).size, 5);
  for (const port of ports) assert.ok(![2379, 2380, 27017, 6733, 6734].includes(port));
  const remapped = body.replace('for port in (2379, 2380, 27017, 6733, 6734):', `for port in (${ports.join(', ')}):`);
  return spawnSync('python3', ['-I', '-c', remapped], {encoding: 'utf8'});
}
test('actual service guard accepts five free test-owned ephemeral ports', async () => {
  const result = guard(await freePorts()); assert.equal(result.status, 0, result.stderr);
});
for (const host of ['127.0.0.1', '::1']) {
  test(`actual service guard refuses each occupied port on ${host} without touching its listener`, async () => {
    for (let index = 0; index < 5; index++) {
      let connections = 0; const listener = await listen(host, socket => {connections++; socket.end();});
      try {
        const occupied = listener.address().port, ports = await freePorts([occupied]); ports[index] = occupied;
        const result = guard(ports); assert.notEqual(result.status, 0);
        assert.match(result.stderr, new RegExp(`Test service port ${occupied} is in use`));
        assert.equal(listener.listening, true); assert.equal(connections, 0);
      } finally {await close(listener);}
    }
  });
}
test('SO_REUSEADDR allows a recently closed test connection instead of mistaking TIME_WAIT for a service', async () => {
  const listener = await listen('127.0.0.1', socket => socket.end('done'));
  const port = listener.address().port;
  try {
    await new Promise((resolve, reject) => {
      const client = net.createConnection({host: '127.0.0.1', port});
      client.on('error', reject); client.resume(); client.on('close', resolve);
    });
  } finally {await close(listener);}
  const ports = await freePorts([port]); ports[2] = port;
  const result = guard(ports); assert.equal(result.status, 0, result.stderr);
});

test('queue runner overrides retain trusted eligibility and replace task defaults only for the head', () => {
  for (const mode of allModes) {
    for (const event of ['pull_request', 'push', 'schedule', 'workflow_dispatch']) {
      for (const label of ['', 'full-ci', 'merge-head']) {
        for (const configured of ['', '["self-hosted","reserved"]', '"ubuntu-latest"']) {
          const c = context(event); c.ref = 'refs/heads/master';
          c.event.pull_request.labels = label ? [{name: label}] : [];
          const vars = {HEAD_RUNS_ON: configured, QUICK_RUNS_ON: '["self-hosted","fiona-speedle"]'};
          const expected = mode === 'quick' ? ['self-hosted', 'fiona-speedle'] :
            mode === 'weekly' ? weeklyRunner :
            event === 'pull_request' && label === 'merge-head' && configured ? JSON.parse(configured) : routeFor(mode);
          assert.deepEqual(route(c, {mode}, vars), expected);
          c.event.pull_request.head.repo.full_name = 'outsider/fork';
          if (event === 'pull_request') assert.equal(route(c, {mode}, vars), 'ubuntu-latest');
          c.repository = 'outsider/copy';
          assert.equal(route(c, {mode}, vars), 'ubuntu-latest');
        }
      }
    }
  }
});
test('quick steps support macOS Bash without Docker or Linux-only tooling', () => {
  for (const name of ['Select changed packages', 'Select quick content checks', 'Check changed Go formatting',
    'Test changed packages without integration services', 'Check container dispatcher without Docker',
    'Verify quick documentation walkthroughs']) {
    assert.match(step(name), /if: inputs\.mode == 'quick'/);
    assert.doesNotMatch(script(name), /docker|flock|mapfile|readarray|xargs|grep -P|sed -i/);
  }
  const identity = spawnSync('/bin/bash', ['-c', script('Verify self-hosted runner identity')], {
    encoding: 'utf8', env: {...process.env, RUNNER_NAME: 'fiona', RUNNER_OS: 'macOS', RUNNER_ARCH: 'ARM64', CI_TASK: 'quick'},
  });
  assert.equal(identity.status, 0, identity.stderr);
  // The changed-path diff reads the base commit, so quick keeps full history.
  assert.match(step('Checkout code'),
    /fetch-depth: \$\{\{ \(inputs\.mode == 'build' \|\| inputs\.mode == 'quick'\) && '0' \|\| '1' \}\}/,
    'quick needs the pull request base commit in the checkout');
  for (const name of ['go vet', 'go mod tidy check', 'Build']) assert.match(step(name), /inputs\.mode == 'quick'/);
});
test('quick clears inherited integration configuration so MySQL tests use their no-DSN skip', () => {
  const env = testEnvironment('quick');
  assert.equal(env.STORE_TYPE, 'file');
  assert.equal(env.PMS_ENDPOINT, 'http://127.0.0.1:0');
  assert.equal(env.ADS_ENDPOINT, 'http://127.0.0.1:0');
  for (const key of [...cleanKeys, 'SPEEDLE_TEST_STORE_PROPS', 'SPEEDLE_MYSQL_TEST_DSN', 'SPEEDLE_REQUIRE_MYSQL',
    'SPEEDLE_TEST_EXTERNAL_SERVICES', 'SPEEDLE_MYSQL_EXTERNAL', 'SPEEDLE_CLI_COVERPROFILE']) {
    assert.equal(env[key], '', key);
  }
});

test('quick content checks select documentation walkthroughs and propagate walkthrough failures', () => {
  const selection = step('Select quick content checks');
  assert.match(selection, /^        if: inputs\.mode == 'quick'$/m);
  assert.doesNotMatch(selection, /github\.event\.pull_request\.labels/);
  assert.match(step('Verify quick documentation walkthroughs'), /steps\.content\.outputs\.changed == 'true'/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-content-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin/git'), `#!${process.execPath}\nif(process.env.FAIL_BASE){process.stderr.write('fatal: fixture git error\\n');process.exit(3)}\nprocess.stdout.write(process.env.CHANGED.split('|').join('\\0'));\n`);
    fs.chmodSync(path.join(dir, 'bin/git'), 0o755);
    const output = path.join(dir, 'output');
    const env = {...process.env, PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH, PR_BASE: 'base', GITHUB_SHA: 'head', GITHUB_OUTPUT: output};
    for (const [files, selected] of [['docs/page.md', true], ['website/tests/check_docs.py', true], ['docs/deleted.md|website/page.html', true], ['pkg/eval/x.go', false], ['docs-like/x.md', false], ['', false]]) {
      fs.writeFileSync(output, '');
      const result = spawnSync('bash', ['-c', script('Select quick content checks')], {cwd: dir, env: {...env, CHANGED: files}, encoding: 'utf8'});
      assert.equal(result.status, 0, result.stderr);
      assert.equal(fs.readFileSync(output, 'utf8'), `changed=${selected}\n`);
    }
    // Without a pull request base (a non-pull-request caller) the checks run
    // rather than being skipped without evidence.
    fs.writeFileSync(output, '');
    const noBase = spawnSync('bash', ['-c', script('Select quick content checks')], {cwd: dir, env: {...env, PR_BASE: '', CHANGED: ''}, encoding: 'utf8'});
    assert.equal(noBase.status, 0, noBase.stderr);
    assert.equal(fs.readFileSync(output, 'utf8'), 'changed=true\n');
    // A shallow checkout without the base commit fails with a clear message,
    // not a generic git diff error, and keeps git's own diagnostic.
    const missingBase = spawnSync('bash', ['-c', script('Select quick content checks')], {cwd: dir, env: {...env, CHANGED: 'docs/page.md', FAIL_BASE: '1'}, encoding: 'utf8'});
    assert.notEqual(missingBase.status, 0);
    assert.match(missingBase.stderr, /base commit base is missing from the quick checkout/);
    assert.match(missingBase.stderr, /fatal: fixture git error/);
    // Intercept commands, retaining the actual shell's fail-fast behavior.
    for (const tool of ['go', 'python3']) {
      fs.writeFileSync(path.join(dir, 'bin', tool), `#!${process.execPath}\nconst args=process.argv.slice(2);require('node:fs').appendFileSync(process.env.RECORD,JSON.stringify(args)+'\\n');if(args[0]==='env')process.stdout.write('go1.26.11\\n');process.exit(args.includes(process.env.FAIL_COMMAND)?7:0);\n`);
      fs.chmodSync(path.join(dir, 'bin', tool), 0o755);
    }
    const record = path.join(dir, 'calls');
    const commands = ['website/tests/check_quick_start.py', 'website/tests/check_embedded.py', './website/tests/docscheck', 'website/tests/check_docs.py'];
    for (const failure of ['', ...commands]) {
      fs.writeFileSync(record, '');
      const result = spawnSync('bash', ['-c', script('Verify quick documentation walkthroughs')], {cwd: dir, env: {...env, RECORD: record, FAIL_COMMAND: failure}, encoding: 'utf8'});
      assert.equal(result.status, failure ? 7 : 0, result.stderr);
      const calls = fs.readFileSync(record, 'utf8').trim().split('\n').map(JSON.parse);
      assert.deepEqual(calls[0], ['env', 'GOVERSION']);
      assert.equal(calls.length, failure ? commands.indexOf(failure) + 2 : 5);
      if (!failure) {
        assert.deepEqual(calls.slice(1), [
          // Quick start builds this checkout with the installed toolchain; the
          // embedded guide builds published v1.9.0, which needs the latest
          // toolchain until a release declares the new minimum (#484).
          ['-I', commands[0], '--toolchain', 'go1.26.11'],
          ['-I', commands[1], '--toolchain', 'go1.27.4', '--candidate'],
          ['test', '-count=1', commands[2]], ['-I', commands[3]],
        ]);
      }
    }
  } finally {fs.rmSync(dir, {recursive: true, force: true});}
});

test('quick dispatcher check vets and builds natively and propagates each failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-quick-dispatch-'));
  try {
    fs.writeFileSync(path.join(dir, 'go'), `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.RECORD,JSON.stringify(process.argv.slice(2))+'\\n');process.exit(process.argv[2]===process.env.FAIL_COMMAND?7:0);\n`);
    fs.chmodSync(path.join(dir, 'go'), 0o755);
    for (const FAIL_COMMAND of ['', 'vet', 'build']) {
      const RECORD = path.join(dir, 'calls-' + (FAIL_COMMAND || 'ok'));
      const result = spawnSync('/bin/bash', ['-c', script('Check container dispatcher without Docker')], {
        cwd: dir, encoding: 'utf8', env: {...process.env, FAIL_COMMAND, RECORD, RUNNER_TEMP: dir, PATH: dir + path.delimiter + process.env.PATH},
      });
      assert.equal(result.status, FAIL_COMMAND ? 7 : 0, result.stderr);
      const calls = fs.readFileSync(RECORD, 'utf8').trim().split('\n').map(JSON.parse);
      assert.deepEqual(calls[0], ['vet', './deployment/container/dispatch']);
      if (FAIL_COMMAND === 'vet') assert.equal(calls.length, 1);
      else assert.deepEqual(calls[1], ['build', '-o', path.join(dir, 'quick-dispatch'), './deployment/container/dispatch']);
    }
  } finally {fs.rmSync(dir, {recursive: true, force: true});}
});

test('nightly govulncheck retries transient network errors and does not retry vulnerability findings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedle-govulncheck-retry-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    for (const tool of ['python3', 'node', 'docker', 'id', 'sg', 'bash']) {
      fs.writeFileSync(path.join(bin, tool), `#!${process.execPath}
const a=process.argv.slice(2);
if(${JSON.stringify(tool)}==='bash'&&!String(a[0]).startsWith('scripts/ci/validate-')){const r=require('node:child_process').spawnSync(${JSON.stringify(realBash)},a,{stdio:'inherit'});process.exit(r.status===null?1:r.status)}
if(${JSON.stringify(tool)}==='id'){console.log(a[0]==='-un'?'runner':'runner docker');process.exit(0)}
process.exit(0);\n`);
      fs.chmodSync(path.join(bin, tool), 0o755);
    }
    fs.writeFileSync(path.join(bin, 'go'), `#!${process.execPath}
const fs=require('node:fs');const a=process.argv.slice(2);
if(a[0]==='env'){console.log(a[1]==='CC'?'true':'go1.27.4');process.exit(0)}
if(a.includes('golang.org/x/vuln/cmd/govulncheck@v1.9.0')){
  const n=fs.existsSync(process.env.ATTEMPTS)?Number(fs.readFileSync(process.env.ATTEMPTS,'utf8'))+1:1;
  fs.writeFileSync(process.env.ATTEMPTS,String(n));
  if(process.env.MODE==='transient'&&n<3){console.error('Get "https://proxy.golang.org/...": dial tcp 142.251.33.81:443: i/o timeout');process.exit(1)}
  if(process.env.MODE==='finding'){console.error('Vulnerability #1: GO-2026-0001');process.exit(3)}
}
process.exit(0);\n`);
    fs.chmodSync(path.join(bin, 'go'), 0o755);

    for (const [mode, expectedStatus, expectedAttempts, expectedCheck] of [
      ['transient', 0, 3, /^govulncheck=0:govulncheck\.log$/m],
      ['finding', 1, 1, /^govulncheck=3:govulncheck\.log$/m],
    ]) {
      const results = path.join(dir, 'results-' + mode);
      const attempts = path.join(dir, 'attempts-' + mode);
      const run = spawnSync(realBash, [path.join(repoRoot, 'scripts/ci/run-go-tests.sh'), 'nightly'], {
        cwd: repoRoot, encoding: 'utf8', env: {
          ...process.env, MODE: mode, ATTEMPTS: attempts, SPEEDLE_NET_RETRY_DELAY: '0',
          RESULTS_DIR: results, DOCKER_CONFIG: path.join(dir, 'docker-config'),
          PATH: bin + path.delimiter + process.env.PATH,
        },
      });
      assert.equal(run.status, expectedStatus, run.stderr);
      assert.equal(Number(fs.readFileSync(attempts, 'utf8')), expectedAttempts, mode);
      assert.match(fs.readFileSync(path.join(results, 'checks.txt'), 'utf8'), expectedCheck);
    }
  } finally {fs.rmSync(dir, {recursive: true, force: true});}
});
