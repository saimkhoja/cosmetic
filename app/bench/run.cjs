// Times the slow paths in a real browser, CPU slowed 4x like a shop PC.
// Usage: node bench/run.cjs [items] [port]   (with npx vite --config bench/vite.config.ts --port <port> running)
const { chromium } = require('playwright');
const n = Number(process.argv[2] || 6000), port = process.argv[3] || 5199, base = `http://localhost:${port}/?n=${n}`;
const ms = (t) => Math.round(t);
(async () => {
  const b = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const out = {};
  const open = async (q) => {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 860 } }); const p = await ctx.newPage();
    p.on('pageerror', (e) => console.log('ERR', e.message));
    const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const t0 = Date.now(); await p.goto(base + q); return { p, ctx, t0 };
  };
  // till: first screen, then a scanner typing 13 digits + Enter, until the line is in the sale
  {
    const { p, ctx, t0 } = await open('&view=till');
    await p.locator('#scan').waitFor(); await p.locator('.ptile').first().waitFor(); out.till_open = Date.now() - t0;
    await p.context().setOffline(true);
    for (const [k, i] of [['scan1', 4321], ['scan2', Math.floor(n / 2) + 7], ['scan3', n - 3]]) {
      const code = String(6000000000000 + i * 7);
      const t = await p.evaluate(async (code) => {
        const el = document.getElementById('scan'); el.focus();
        const s = performance.now();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        for (const ch of code) { setter.call(el, el.value + ch); el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); }
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const want = document.querySelectorAll('[id^="ln-"]').length + 1;
        while (document.querySelectorAll('[id^="ln-"]').length < want) await new Promise((r) => setTimeout(r, 0));
        return performance.now() - s;
      }, code);
      out['till_' + k] = ms(t);
    }
    // typing a name in the search box
    out.till_search = ms(await p.evaluate(async () => {
      const el = document.getElementById('scan'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 50));
      const s = performance.now();
      for (const ch of 'savon gold') { setter.call(el, el.value + ch); el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); }
      return performance.now() - s;
    }));
    await ctx.close();
  }
  // stock entry: 1000 lines entered, then typing one quantity
  {
    const { p, ctx, t0 } = await open('&view=picker');
    await p.locator('#pscan').waitFor(); out.picker_open = Date.now() - t0;
    out.picker_fill1000 = ms(await p.evaluate(async () => {
      const s = performance.now(); const ps = window.__products;
      for (let i = 0; i < 1000; i++) window.__setLine(ps[i * 5 % ps.length], { n: '2' });
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); return performance.now() - s;
    }));
    out.picker_type_qty = ms(await p.evaluate(async () => {
      const el = document.querySelector('input[id^="pq-"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const s = performance.now();
      for (const ch of '125') { setter.call(el, el.value + ch); el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); }
      return (performance.now() - s) / 3;
    }));
    out.picker_scan = ms(await p.evaluate(async (code) => {
      const el = document.getElementById('pscan'); el.focus(); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const s = performance.now();
      for (const ch of code) { setter.call(el, el.value + ch); el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); }
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); return performance.now() - s;
    }, String(6000000000000 + 4242 * 7)));
    await ctx.close();
  }
  // inventory page
  {
    const { p, ctx, t0 } = await open('&view=inv&role=admin');
    await p.locator('table.t tbody tr').first().waitFor({ timeout: 120000 }); out.inventory_open = Date.now() - t0;
    await ctx.close();
  }
  console.log(JSON.stringify({ items: n, ...out }));
  await b.close();
})();
