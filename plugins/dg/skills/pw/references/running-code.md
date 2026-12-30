# Running Custom Playwright Code

Use `dg pw-code` to execute arbitrary Playwright code for advanced scenarios not covered by CLI commands.

## Approval

`dg pw-code` is its own command, not a `dg pw` subcommand. `dg pw run-code` prints `run-code moved to pw-code (it needs your approval each time).` and exits 2.

Code passed to `dg pw-code` runs in the daemon with full access to the page, the browser context, and the file system. The `Bash(dg pw *)` allow rule does not match `dg pw-code`, and the skill does not list it in `allowed-tools`, so Claude Code asks you before every run. This keeps one approved `dg pw` rule from also approving arbitrary code. The daemon accepts code only from the `dg pw-code` client; a `dg pw` command cannot reach it.

Do not add `dg pw-code` to an allow rule.

While `pw.phi_sites` in `config.toml` lists a site, `dg pw-code` is refused: its page holds the cookies of a listed site. Use the `dg pw` verbs.

## Syntax

```bash
dg pw-code [-s=<name>] [--raw] "async page => {
  // Your Playwright code here
  // Access page.context() for browser context operations
}"
```

## Geolocation

```bash
dg pw-code "async page => {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 37.7749, longitude: -122.4194 });
}"

dg pw-code "async page => {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 51.5074, longitude: -0.1278 });
}"

dg pw-code "async page => {
  await page.context().clearPermissions();
}"
```

## Permissions

```bash
dg pw-code "async page => {
  await page.context().grantPermissions([
    'geolocation',
    'notifications',
    'camera',
    'microphone'
  ]);
}"

dg pw-code "async page => {
  await page.context().grantPermissions(['clipboard-read'], {
    origin: 'https://example.com'
  });
}"
```

## Media Emulation

```bash
dg pw-code "async page => {
  await page.emulateMedia({ colorScheme: 'dark' });
}"

dg pw-code "async page => {
  await page.emulateMedia({ colorScheme: 'light' });
}"

dg pw-code "async page => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
}"

dg pw-code "async page => {
  await page.emulateMedia({ media: 'print' });
}"
```

## Wait Strategies

```bash
dg pw-code "async page => {
  await page.waitForLoadState('networkidle');
}"

dg pw-code "async page => {
  await page.locator('.loading').waitFor({ state: 'hidden' });
}"

dg pw-code "async page => {
  await page.waitForFunction(() => window.appReady === true);
}"

dg pw-code "async page => {
  await page.locator('.result').waitFor({ timeout: 10000 });
}"
```

## Frames and Iframes

```bash
dg pw-code "async page => {
  const frame = page.locator('iframe#my-iframe').contentFrame();
  await frame.locator('button').click();
}"

dg pw-code "async page => {
  const frames = page.frames();
  return frames.map(f => f.url());
}"
```

## File Downloads

```bash
dg pw-code "async page => {
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download' }).click();
  const download = await downloadPromise;
  await download.saveAs('./downloaded-file.pdf');
  return download.suggestedFilename();
}"
```

## Clipboard

```bash
dg pw-code "async page => {
  await page.context().grantPermissions(['clipboard-read']);
  return await page.evaluate(() => navigator.clipboard.readText());
}"

dg pw-code "async page => {
  await page.evaluate(text => navigator.clipboard.writeText(text), 'Hello clipboard!');
}"
```

## Page Information

```bash
dg pw-code "async page => {
  return await page.title();
}"

dg pw-code "async page => {
  return page.url();
}"

dg pw-code "async page => {
  return await page.content();
}"

dg pw-code "async page => {
  return page.viewportSize();
}"
```

## JavaScript Execution

```bash
dg pw-code "async page => {
  return await page.evaluate(() => {
    return {
      userAgent: navigator.userAgent,
      language: navigator.language,
      cookiesEnabled: navigator.cookieEnabled
    };
  });
}"

dg pw-code "async page => {
  const multiplier = 5;
  return await page.evaluate(m => document.querySelectorAll('li').length * m, multiplier);
}"
```

## Error Handling

```bash
dg pw-code "async page => {
  try {
    await page.getByRole('button', { name: 'Submit' }).click({ timeout: 1000 });
    return 'clicked';
  } catch (e) {
    if (e.name !== 'TimeoutError') throw e;
    return 'element not found';
  }
}"
```

## Complex Workflows

```bash
dg pw-code "async page => {
  await page.goto('https://example.com/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('user@example.com');
  await page.getByRole('textbox', { name: 'Password' }).fill('secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/dashboard');
  return 'Login successful';
}"
dg pw state save app-login

dg pw-code "async page => {
  const results = [];
  for (let i = 1; i <= 3; i++) {
    await page.goto(\`https://example.com/page/\${i}\`);
    const items = await page.locator('.item').allTextContents();
    results.push(...items);
  }
  return results;
}"
```
