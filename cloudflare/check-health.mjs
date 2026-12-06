const site = new URL(process.argv[2] ?? 'https://coinbook.pages.dev');

async function check(pathname, validate) {
  const response = await fetch(new URL(pathname, site), {
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  if (!await validate(response)) throw new Error('unexpected response');
}

const results = await Promise.allSettled([
  check('/', async response =>
    response.headers.get('Content-Type')?.includes('text/html') &&
    (await response.text()).includes('id="auth-identifier"')),
  check('/api/health', async response =>
    (await response.json())?.ok === true),
]);

for (const [index, result] of results.entries()) {
  const label = ['Coinbook homepage', 'Coinbook database readiness'][index];
  if (result.status === 'rejected') {
    const detail = result.reason instanceof Error ? result.reason.message : String(result.reason);
    console.error(`${label} failed (${detail})`);
    process.exitCode = 1;
  } else {
    console.log(`${label} passed`);
  }
}
