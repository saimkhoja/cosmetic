import { expect, test, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';

// One full working day, on a fresh install: setup, logins, categories and catalogue, a supplier,
// goods in and the bill paid, deliveries received by the shop, orders prepared at the till (pcs,
// dozen, half dozen; one offline) and approved, edited or rejected by the shop admin, printed at the
// till, an offline sale, an invoice correction, the day end report, price tickets, a return to the
// store, statements and the trial balance.
const PW = { admin: 'AdminPass2026', op: 'OperatorPass2026', shop: 'ShopAdmin2026', till: 'TillPass2026x' };
const firstPw: Record<string, string> = {};

async function open(browser: Browser) {
  const ctx = await browser.newContext({ acceptDownloads: true });
  // also in the frame each price ticket prints from (a print job each): those are kept on the page
  await ctx.addInitScript(() => { const top = window.top as unknown as { __prints: string[] }; if (window === window.top) top.__prints = []; window.print = () => { top.__prints.push(document.getElementById('print-area')!.innerText); window.dispatchEvent(new Event('afterprint')); }; });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw e; });
  return { ctx, page };
}
async function signIn(page: Page, user: string, pw: string) {
  await page.goto('/');
  await page.fill('#lu', user); await page.fill('#lp', pw); await page.click('#lbtn');
}
async function firstSignIn(page: Page, user: string, newPw: string) {
  await signIn(page, user, firstPw[user]);
  await expect(page.getByText('Choose your own password')).toBeVisible();
  const f = page.locator('input[type=password]');
  await f.nth(0).fill(newPw); await f.nth(1).fill(newPw);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.locator('header.top')).toBeVisible();
}
/** The Shop Admin opens the locked Invoices tab with the passcode the Admin gave. */
async function openInvoices(page: Page, code = '4821') {
  await page.getByRole('link', { name: 'Invoices' }).click();
  await expect(page.locator('#invlock')).toContainText('Invoices are locked');
  await page.fill('#pcode', code); await page.click('#pcodebtn');
}
/** Opens a group of options on the Settings page, if it is closed. */
async function openGroup(page: Page, id: string) {
  const g = page.locator('#og-' + id);
  if ((await g.getAttribute('open')) === null) await g.locator('summary').click();
  await expect(g).toHaveAttribute('open', '');
}
/** Opens the till and waits until it has read its items, so a scan is not lost while it loads. */
async function openTill(page: Page) {
  await page.goto('/till');
  await expect(page.locator('.ptile').first()).toBeVisible();
}
/** A figure on the slip in view, by its label, e.g. "Invoice Value CDF" or "Total of the day". */
const slipValue = async (page: Page, label: string) => Number(new RegExp(label + '\\s*:\\s*([\\d.]+)').exec(await page.locator('#slips').innerText())![1]);
const prints = (page: Page) => page.evaluate(() => (window as unknown as { __prints: string[] }).__prints);

test('a full day in SIM', async ({ browser }) => {
  const { page: admin } = await open(browser);
  // ---- first-run setup creates the Admin
  await admin.goto('/');
  await expect(admin.getByText('Set up QuickSales')).toBeVisible();
  const setupField = (label: string) => admin.locator('.field', { hasText: label }).locator('input').first();
  await setupField('Your full name').fill('Mireille Tshibanda');
  await setupField('Password (10+').fill(PW.admin); await setupField('Password again').fill(PW.admin);
  await setupField('Company name').fill('SIM Beauté Distribution SARL');
  await setupField('Phone').fill('+243 81 000 0000');
  await admin.locator('.frow.three').nth(0).locator('input').nth(0).fill('SIM Beauté Gombe');
  await admin.locator('.frow.three').nth(0).locator('input').nth(1).fill('GOM');
  await admin.getByRole('button', { name: 'Add another shop' }).click();
  await admin.locator('.frow.three').nth(1).locator('input').nth(0).fill('SIM Beauté Limete');
  await admin.locator('.frow.three').nth(1).locator('input').nth(1).fill('LIM');
  await admin.getByRole('button', { name: /Create Admin/ }).click();
  await expect(admin.getByRole('heading', { name: 'Admin dashboard' })).toBeVisible();
  // screen colours: Auto, then Light, then Dark, kept after a reload
  await expect(admin.locator('#themebtn')).toHaveAttribute('title', /Auto/);
  await admin.click('#themebtn'); await expect(admin.locator('html')).toHaveAttribute('data-theme', 'light');
  await admin.click('#themebtn'); await expect(admin.locator('html')).toHaveAttribute('data-theme', 'dark');
  await admin.reload(); await expect(admin.locator('html')).toHaveAttribute('data-theme', 'dark');
  await admin.click('#themebtn'); await expect(admin.locator('html')).not.toHaveAttribute('data-theme', /./);

  // ---- logins for the other roles; each gets a one-time password
  await admin.getByRole('link', { name: 'Users' }).click();
  for (const [name, user, role, shop] of [['Joseph Mbala', 'operator', 'whop', ''], ['Patrick Kabongo', 'admin.gombe', 'shopadmin', 'SIM Beauté Gombe'], ['Grace Mbuyi', 'till.gombe', 'till', 'SIM Beauté Gombe']]) {
    await admin.getByRole('button', { name: 'Create login' }).click();
    await admin.fill('#un', name); await admin.fill('#uu', user);
    await admin.selectOption('#ur', role);
    if (shop) await admin.selectOption('#us', { label: shop });
    firstPw[user] = await admin.inputValue('#up');
    await admin.locator('.modal footer').getByRole('button', { name: 'Create login' }).click();
    await expect(admin.getByText('Give these details to')).toBeVisible();
    await admin.getByRole('button', { name: 'Done' }).click();
  }
  await expect(admin.locator('table.t tbody tr')).toHaveCount(4);

  // ---- categories are made by the Admin; one is seasonal
  await admin.getByRole('link', { name: 'Inventory' }).click();
  await admin.getByRole('button', { name: 'Categories' }).click();
  for (const c of ['Skin care', 'Make-up']) { await admin.fill('#catname', c); await admin.getByRole('button', { name: 'Add category' }).click(); await expect(admin.locator('.modal tr', { hasText: c })).toBeVisible(); }
  await admin.fill('#catname', 'School'); await admin.locator('.modal label.switch').click(); await admin.locator('.modal .mchips label', { hasText: 'Sep' }).click();
  await admin.getByRole('button', { name: 'Add category' }).click();
  await expect(admin.locator('.modal tr', { hasText: 'School' })).toContainText('Sep');
  await admin.locator('.modal footer').getByRole('button', { name: 'Close' }).click();

  // ---- a carton item through the form, with a half dozen price
  await admin.getByRole('button', { name: 'Add new item' }).click();
  await admin.fill('#in', 'Shea body lotion 400 ml'); await admin.selectOption('#ic', 'Skin care');
  await admin.fill('#icc', '76'); await admin.fill('#ipc', '24'); await admin.fill('#isell', '5'); await admin.fill('#ihz', '29'); await admin.fill('#idz', '57'); await admin.fill('#ictn', '108');
  await admin.fill('#iqc', '8');
  await expect(admin.locator('#iprev')).toContainText('14 250 CDF');
  await admin.getByRole('button', { name: 'Save item' }).click();
  await expect(admin.getByText('Item added')).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'Shea body lotion' })).toContainText('192 pcs');

  // ---- Excel import: the app's own template plus the user's CSV
  await admin.getByRole('button', { name: 'Import from Excel' }).click();
  const [dl] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: 'Download Excel template' }).click()]);
  const tpl = path.join(test.info().outputDir, 'template.xlsx'); await dl.saveAs(tpl);
  await admin.setInputFiles('.modal input[type=file]', tpl);
  await expect(admin.getByText('3 ready')).toBeVisible();
  await admin.click('#impBtn');
  await expect(admin.getByText('3 items imported, 2 new categories made')).toBeVisible();   // Hair care, Fragrance
  const csv = path.join(test.info().outputDir, 'items.csv');
  fs.writeFileSync(csv, 'Nom;Catégorie;Carton cost USD;Pcs per carton;Price per pc USD;Price per dozen USD;Price per carton USD;Opening cartons\nMatte lipstick;Make-up;76;48;3;33;130;5\nAloe vera gel 300 ml;Skin care;60;24;4;45;90;1\n');
  await admin.getByRole('button', { name: 'Import from Excel' }).click();
  await admin.setInputFiles('.modal input[type=file]', csv);
  await expect(admin.getByText('1 ready')).toBeVisible();
  await expect(admin.getByText('1 skipped')).toBeVisible();
  await admin.click('#impBtn');
  await expect(admin.getByText('5 items').first()).toBeVisible();

  // ---- a supplier with credit terms
  await admin.getByRole('link', { name: 'Accounts' }).click();
  await admin.getByRole('button', { name: 'Add supplier' }).click();
  await admin.fill('#sname', 'Beauté Import SARL'); await admin.fill('#sdays', '30');
  await admin.locator('.modal .search input').fill('Shea'); await admin.locator('.modal .mchips label', { hasText: 'Shea body lotion' }).click();
  await admin.getByRole('button', { name: 'Save supplier' }).click();
  await expect(admin.getByText('Supplier added')).toBeVisible();
  // a supplier added by mistake is deleted
  await admin.getByRole('button', { name: 'Add supplier' }).click();
  await admin.fill('#sname', 'Wrong Supplier'); await admin.getByRole('button', { name: 'Save supplier' }).click();
  await expect(admin.locator('tr', { hasText: 'Wrong Supplier' })).toBeVisible();
  admin.once('dialog', (d) => void d.accept());
  await admin.locator('tr', { hasText: 'Wrong Supplier' }).getByTitle('Delete supplier').click();
  await expect(admin.getByText('Wrong Supplier deleted')).toBeVisible();
  await expect(admin.locator('main tbody tr')).toHaveCount(1);

  // ---- the warehouse operator: no costs, sends to both shops, corrects one delivery
  const { page: op } = await open(browser);
  await firstSignIn(op, 'operator', PW.op);
  await expect(op.getByRole('heading', { name: 'Inventory' })).toBeVisible();
  await expect(op.getByText('Cost prices hidden for your role')).toBeVisible();
  // goods from the supplier: the supplier must be chosen; quantities only
  await op.getByRole('link', { name: 'Goods in' }).click();
  await op.getByRole('button', { name: 'Receive from supplier' }).click();
  await op.getByLabel('Quantity Shea body lotion 400 ml').fill('2');
  await expect(op.locator('.modal .plist tbody tr').first()).toContainText('Aloe vera gel');        // the row does not jump to the top
  await expect(op.locator('#picked')).toContainText('Shea body lotion 400 ml');                  // the list to check before confirming
  await expect(op.locator('#picked')).toContainText('2 ctn (48 pcs)');
  await op.getByRole('button', { name: 'Add to store stock' }).click();
  await expect(op.locator('.modal .lerr')).toContainText('Choose the supplier');
  await op.selectOption('#gsup', { label: 'Beauté Import SARL' });
  await op.fill('#gref', 'BL 4471');
  await op.getByRole('button', { name: 'Add to store stock' }).click();
  await expect(op.getByText('GRN-0001 saved: 48 units added')).toBeVisible();
  await expect(op.locator('tr', { hasText: 'GRN-0001' })).toContainText('Waiting for the bill');
  await op.getByRole('link', { name: 'Deliveries' }).click();
  await op.getByRole('button', { name: 'New delivery' }).click();
  await op.locator('.modal label.chip', { hasText: 'Gombe' }).click();
  await op.locator('.modal label.chip', { hasText: 'Limete' }).click();
  await op.getByLabel('Send Shea body lotion 400 ml').fill('2');
  await op.getByLabel('Send Matte lipstick').fill('1');
  await expect(op.locator('.modal')).toContainText('to each of 2 outlets');
  await expect(op.locator('#picked')).toContainText('Matte lipstick');
  await expect(op.locator('#picked')).toContainText('2 items, 96 units');                         // 2 ctn of 24 + 1 ctn of 48
  await op.getByRole('button', { name: 'Send stock' }).click();
  await expect(op.getByText('2 deliveries sent: DEL-0001, DEL-0002')).toBeVisible();
  await op.locator('.card', { hasText: 'DEL-0002' }).getByRole('button', { name: 'Edit' }).click();
  await op.locator('.modal label.chip', { hasText: 'Gombe' }).click();
  await op.fill('#dreason', 'Loaded on the Gombe truck');
  await op.getByRole('button', { name: 'Save changes' }).click();
  await expect(op.getByText('Delivery updated')).toBeVisible();
  await expect(op.locator('.card', { hasText: 'DEL-0001' })).toContainText('Waiting for the shop to receive');
  await op.getByRole('link', { name: 'Shop stock' }).click();
  const sheaRow = op.locator('tr', { hasText: 'Shea body lotion' });
  await expect(sheaRow).toContainText('240 pcs');                      // 192 + 48 from the supplier; nothing has left the store yet
  await expect(sheaRow).toContainText('+96 on the way');
  await expect(op.locator('#stockvalue')).toHaveCount(0);              // the warehouse sees quantities, not values

  // ---- the shop admin receives: one in full, one short with a note
  const { page: shop } = await open(browser);
  await firstSignIn(shop, 'admin.gombe', PW.shop);
  await expect(shop.getByText('2 to receive')).toBeVisible();
  await shop.getByRole('link', { name: 'Deliveries' }).click();
  await shop.locator('.card', { hasText: 'DEL-0001' }).getByRole('button', { name: 'Receive' }).click();
  await shop.getByRole('button', { name: 'Approve and add to shop stock' }).click();
  await expect(shop.getByText('DEL-0001 received: 96 of 96 units')).toBeVisible();
  await shop.locator('.card', { hasText: 'DEL-0002' }).getByRole('button', { name: 'Receive' }).click();
  await shop.getByLabel('Received Shea body lotion 400 ml').fill('24');
  await shop.getByRole('button', { name: 'Approve and add to shop stock' }).click();
  await expect(shop.locator('.modal .lerr')).toContainText('arrived short');
  await shop.fill('#rnote', 'One carton missing from the truck');
  await shop.getByRole('button', { name: 'Approve and add to shop stock' }).click();
  await expect(shop.getByText('DEL-0002 received: 72 of 96 units')).toBeVisible();
  await expect(shop.locator('.card', { hasText: 'DEL-0002' })).toContainText('Received, some short');

  // ---- the till operator: customer name first, then items, then send for approval
  const { ctx: tillCtx, page: till } = await open(browser);
  await firstSignIn(till, 'till.gombe', PW.till);
  await expect(till.locator('nav a')).toHaveCount(1);
  await expect(till.locator('.ptile', { hasText: 'Shea body lotion' })).toContainText('72 in shop');   // 48 + 24 received
  await till.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await expect(till.getByText('Type the customer name first')).toBeVisible();
  await till.fill('#cust', 'Mama Nzuzi'); await till.press('#cust', 'Enter');
  await expect(till.locator('#custname')).toHaveText('Mama Nzuzi');
  await till.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await till.locator('.ubtn', { hasText: 'pcs' }).first().click();
  await till.locator('.ptile', { hasText: 'Matte lipstick' }).click();
  await till.locator('.ubtn', { hasText: 'dzn' }).click();
  await till.getByRole('button', { name: 'Print invoice and send for approval' }).click();
  await expect(till.getByText(/Invoice GOM-T\d-\d{6} for Mama Nzuzi, .* printed and sent to the shop admin for approval/)).toBeVisible();
  const tillInv1 = (await prints(till)).at(-1)!;                        // the till prints the invoice itself, customer and shop copies
  expect(tillInv1).toContain('Customer: MAMA NZUZI'); expect(tillInv1).toContain('Copie client'); expect(tillInv1).toContain('Copie magasin'); expect(tillInv1).not.toContain('BON DE COMMANDE');
  const noMama = /INVOICE # : (GOM-T\d-\d{6})/.exec(tillInv1)![1];
  await expect(till.locator('.myorders')).toContainText('Waiting for approval', { timeout: 30000 });
  // a second order while offline is kept and sent later
  await tillCtx.setOffline(true);
  await till.reload();
  await expect(till.locator('.offline-bar')).toBeVisible();
  await till.fill('#cust', 'Papa Lokwa'); await till.press('#cust', 'Enter');
  await till.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await till.locator('.ubtn', { hasText: 'half dzn' }).click();
  await till.getByRole('button', { name: 'Print invoice and send for approval' }).click();
  await expect(till.locator('.pill')).toContainText('1 saved on device');
  await expect(till.locator('.myorders')).toContainText('Not sent yet');
  const tillInv2 = (await prints(till)).at(-1)!;                        // printed offline too, with the till's next number
  const noPapa = /INVOICE # : (GOM-T\d-\d{6})/.exec(tillInv2)![1];
  expect(tillInv2).toContain('HALF DZN'); expect(tillInv2).toMatch(/82650/); expect(tillInv2).toContain('Total T.T.C - CDF');
  expect(tillInv2).toContain('Sales Person'); expect(tillInv2).toContain('Customer: PAPA LOKWA');
  await tillCtx.setOffline(false);
  await till.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(till.locator('.pill')).toContainText('all synced', { timeout: 40000 });
  await till.fill('#cust', 'Tata Mbo'); await till.press('#cust', 'Enter');
  await till.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await till.locator('.ubtn', { hasText: 'pcs' }).first().click();
  await till.getByRole('button', { name: 'Print invoice and send for approval' }).click();

  // ---- the shop admin reviews from the panel without touching the sale being made:
  //      edits one order and approves it, approves one as it is, rejects one
  await shop.getByRole('link', { name: 'Till' }).click();
  const review = shop.locator('.review');
  await expect(review.locator('.rcard', { hasText: 'Tata Mbo' })).toBeVisible({ timeout: 30000 });
  // the search box over the panel finds a waiting order without reading down the queue
  await expect(review.locator('.cart-h .chip')).toHaveText('3');
  await shop.fill('#rsearch', 'nzuzi');
  await expect(review.locator('.rcard', { hasText: 'Mama Nzuzi' })).toBeVisible();
  await expect(review.locator('.rcard', { hasText: 'Tata Mbo' })).toHaveCount(0);
  await expect(review.locator('.cart-h .chip')).toHaveText('1 of 3');
  await shop.fill('#rsearch', 'lipstick');                                   // an item on the order finds it too
  await expect(review.locator('.rcard', { hasText: 'Mama Nzuzi' })).toBeVisible();
  await shop.fill('#rsearch', 'Grace');                                      // so does the till operator who sent it
  await expect(review.locator('.rcard', { hasText: 'Mama Nzuzi' })).toBeVisible();
  await shop.fill('#rsearch', 'zzzz');
  await expect(review.getByText(/No order waiting matches/)).toBeVisible();
  await shop.getByRole('button', { name: 'Clear the search' }).click();
  await expect(review.locator('.rcard', { hasText: 'Tata Mbo' })).toBeVisible();
  await shop.fill('#cust', 'Counter customer'); await shop.press('#cust', 'Enter');
  await shop.locator('.ptile', { hasText: 'Matte lipstick' }).click(); await shop.locator('.ubtn', { hasText: 'pcs' }).first().click();
  await review.locator('.rcard', { hasText: 'Mama Nzuzi' }).getByRole('button', { name: 'Edit order for Mama Nzuzi' }).click();
  await expect(shop.locator('.modal tbody tr')).toHaveCount(2);
  await shop.locator('.modal tr', { hasText: 'Shea body lotion' }).getByLabel('One more').click();
  await shop.click('#oapprove');
  await expect(shop.getByText(new RegExp(`Invoice ${noMama} for Mama Nzuzi changed and approved, .* Printing the corrected invoice`))).toBeVisible();
  const inv1 = (await prints(shop)).at(-1)!;                            // changed before approving: the corrected invoice prints, same number
  expect(inv1).toContain(`INVOICE # : ${noMama}`); expect(inv1).toContain('FACTURE MODIFIÉE'); expect(inv1).toContain('Customer: MAMA NZUZI');
  expect(inv1).toContain('Grace Mbuyi'); expect(inv1).toContain('Copie magasin');
  const printedBefore = (await prints(shop)).length;
  await review.locator('.rcard', { hasText: 'Papa Lokwa' }).getByRole('button', { name: 'Approve order for Papa Lokwa' }).click();
  await expect(shop.getByText(new RegExp(`Invoice ${noPapa} for Papa Lokwa approved, .* Sale complete, nothing to print`))).toBeVisible();
  expect((await prints(shop)).length).toBe(printedBefore);              // approved as printed at the till: nothing prints again
  await expect(shop.locator('#custname')).toHaveText('Counter customer');   // the sale being made is untouched
  await expect(shop.locator('#cart .line')).toHaveCount(1);
  await shop.locator('#cart').getByLabel('Clear sale').click();
  await review.locator('.rcard', { hasText: 'Tata Mbo' }).getByRole('button', { name: 'Reject order for Tata Mbo' }).click();
  await shop.fill('#rreason', 'Customer left');
  await shop.locator('.modal footer').getByRole('button', { name: 'Reject order' }).click();
  // no order is left waiting (a card for deliveries to receive can also sit in this panel, so check the orders)
  await expect(review.getByText('No orders waiting')).toBeVisible();
  await expect(shop.locator('.pill')).toContainText('all synced', { timeout: 40000 });
  // the till operator sees what was decided
  await till.reload();
  await expect(till.locator('.myorders')).toContainText('Rejected, invoice void: Customer left', { timeout: 30000 });
  await expect(till.locator('.morow', { hasText: 'Mama Nzuzi' })).toContainText('Approved');
  // price tickets at the till, with the units chosen
  await till.getByRole('button', { name: 'Tickets' }).click();
  await till.locator('#tunits label', { hasText: 'Half dozen' }).click();
  await till.locator('#tunits label', { hasText: 'Carton' }).click();
  await till.getByLabel('Tickets for Shea body lotion 400 ml').fill('3');
  const before = (await prints(till)).length;
  await till.click('#tprint');
  await expect.poll(async () => (await prints(till)).length).toBe(before + 3);   // 3 tickets, a print job each
  const tk = (await prints(till)).at(-1)!;
  expect(tk).toContain('SHEA BODY LOTION 400 ML'); expect(tk).toContain('14 250 CDF'); expect(tk).toContain('HALF DOZEN (6)'); expect(tk).not.toContain('CARTON');
  await till.locator('.modal footer').getByRole('button', { name: 'Close' }).click();

  // ---- the shop admin sells directly while offline; it is sent when back online
  const shopCtx = shop.context();
  await shopCtx.setOffline(true);
  await shop.reload();
  await expect(shop.locator('.offline-bar')).toBeVisible();
  await shop.fill('#cust', 'Walk-in customer'); await shop.press('#cust', 'Enter');
  await shop.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await shop.locator('.ubtn', { hasText: 'carton' }).click();
  await shop.getByRole('button', { name: 'Take cash and print' }).click();
  await expect(shop.getByText(/Sale GOM-T\d-\d{6} for Walk-in customer done/)).toBeVisible();
  const noWalk = /Sale (GOM-T\d-\d{6}) for Walk-in customer done/.exec((await shop.getByText(/Sale GOM-T\d-\d{6} for Walk-in customer done/).first().innerText()))![1];
  await expect(shop.locator('.pill')).toContainText('1 saved on device');
  await expect(shop.locator('.ptile', { hasText: 'Shea body lotion' })).toContainText('40 in shop'); // 72 - 2 - 6 - 24
  await shopCtx.setOffline(false);
  await shop.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(shop.locator('.pill')).toContainText('all synced', { timeout: 40000 });

  // ---- stock at selling price: the shop admin's own shop, every outlet for the Admin, and the printed valuation
  await shop.getByRole('link', { name: 'Stock', exact: true }).click();
  await expect(shop.locator('#stockvalue')).toContainText('Stock at selling price');
  await expect(shop.locator('main tr', { hasText: 'Shea body lotion' })).toContainText('570 000 CDF');   // 40 x 14 250
  await admin.getByRole('link', { name: 'Shop stock' }).click();
  await expect(admin.locator('#stockvalue')).toContainText('SIM Beauté Gombe');
  await expect(admin.locator('#stockvalue')).toContainText('At cost');
  await admin.locator('.toolbar select').selectOption({ label: 'SIM Beauté Gombe' });
  await expect(admin.locator('main tr', { hasText: 'Shea body lotion' })).toContainText('570 000 CDF');
  await admin.getByRole('button', { name: 'Print stock count sheet' }).click();
  await admin.check('#cntvalue'); await admin.click('#cntprint');
  const val = (await prints(admin)).at(-1)!;
  expect(val).toContain('Stock valuation'); expect(val).toContain('SIM Beauté Gombe'); expect(val).toContain('570 000 CDF'); expect(val).toContain('At cost');

  // ---- correct the approved invoice, then the day end report
  // the Invoices tab is locked until the Admin gives a passcode; a wrong one does not open it
  await openInvoices(shop);
  await expect(shop.locator('#invlock')).toContainText('No passcode has been set yet. Ask the Admin for one');
  await admin.goto('/users');
  await expect(admin.locator('tr', { hasText: 'admin.gombe' })).toContainText('No passcodes yet');
  await admin.locator('tr', { hasText: 'admin.gombe' }).getByTitle('Passcodes: Invoices and shift end report').click();
  await admin.fill('#pc-invoices', '4821'); await admin.fill('#pc-day_end', '7735');
  await admin.click('#pcsave');
  await expect(admin.getByText('Passcode saved. Give it to Patrick Kabongo.')).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'admin.gombe' })).not.toContainText('No passcodes yet');
  await shop.fill('#pcode', '7735'); await shop.click('#pcodebtn');                        // the shift end passcode is another one
  await expect(shop.locator('#invlock')).toContainText('Wrong passcode');
  await expect(shop.locator('main table.t')).toHaveCount(0);
  await shop.fill('#pcode', '4821'); await shop.click('#pcodebtn');
  await expect(shop.locator('main table.t tbody tr')).toHaveCount(3);
  await shop.click('#invlockbtn');                                                          // Lock, and leaving the tab, lock it again
  await expect(shop.locator('#invlock')).toBeVisible();
  await shop.fill('#pcode', '4821'); await shop.click('#pcodebtn');
  await expect(shop.locator('main table.t tbody tr')).toHaveCount(3);
  await expect(shop.locator('tr', { hasText: noMama })).toContainText('Mama Nzuzi');
  await expect(shop.locator('tr', { hasText: noMama })).toContainText('Changed at approval');
  await shop.locator('tr', { hasText: noMama }).getByTitle('Edit invoice').click();
  await shop.locator('.modal tr', { hasText: 'Matte lipstick' }).locator('input').fill('0');   // customer gave the dozen back
  await expect(shop.locator('.modal')).toContainText('Give back to the customer: 94 050 CDF');
  await shop.fill('#ereason', 'Customer returned the lipsticks');
  await shop.getByRole('button', { name: 'Save changes' }).click();
  await expect(shop.getByText('Invoice updated')).toBeVisible();
  await shop.getByRole('link', { name: 'Reports' }).click();
  await shop.getByRole('button', { name: 'Today' }).click();
  await shop.getByRole('button', { name: 'Print day end report' }).click();                // asks for the Shift end report passcode
  await shop.fill('#slipcode', '4821'); await shop.click('#slipbtn');
  await expect(shop.locator('.modal')).toContainText('Wrong passcode');
  await expect(shop.locator('#slips')).toHaveCount(0);
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  const slip = shop.locator('#slips');
  await expect(slip).toContainText('Shift End Report');
  await expect(slip).toContainText('SIM Beauté Gombe');
  const txt = await slip.innerText();
  const n = (k: string) => Number(new RegExp(k + '\\s*:\\s*([\\d.]+)').exec(txt)![1]);
  expect(n('Total Invoice')).toBe(3);
  expect(txt).not.toContain('Total of the day');                // the first shift of the day would only repeat itself
  const v1 = n('Invoice Value CDF');
  expect(n('Return CDF')).toBe(94050);                          // the returned dozen
  expect(n('Balance CDF')).toBe(n('Invoice Value CDF'));
  expect(txt).not.toContain('Shea body lotion');               // no item lines on the slip
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();
  // sales by category: the biggest category first; clicking it lists the items sold in it
  await expect(shop.locator('.catpie .slice').first()).toBeVisible();
  await shop.locator('button.catrow').first().click();
  await expect(shop.locator('#catitems tbody tr').first()).toContainText('CDF');
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();

  // ---- the shop sends 2 pcs back; the warehouse receives them
  await shop.getByRole('link', { name: 'Returns' }).click();
  await shop.getByRole('button', { name: 'New return' }).click();
  await shop.fill('#retr', 'Damaged packaging');
  await shop.getByLabel('Quantity Shea body lotion 400 ml').fill('2');
  await shop.locator('.modal tr', { hasText: 'Shea body lotion' }).locator('select').selectOption('pcs');
  await shop.getByRole('button', { name: 'Send back' }).click();
  await expect(shop.getByText('RET-0001 sent to the central store')).toBeVisible();
  await op.getByRole('link', { name: 'Returns' }).click();
  await op.locator('.card', { hasText: 'RET-0001' }).getByRole('button', { name: 'Receive' }).click();
  await op.getByRole('button', { name: 'Receive into the store' }).click();
  await expect(op.getByText('RET-0001 received: 2 of 2 units')).toBeVisible();
  // the warehouse reads the Gombe stock account; the shop admin has no Statements tab
  await op.getByRole('link', { name: 'Statements' }).click();
  await op.selectOption('#stacc', { label: 'Stock – SIM Beauté Gombe' });
  await expect(op.locator('#sttable')).toContainText('DEL-0001');
  await expect(op.locator('#sttable')).toContainText('RET-0001');
  await expect(shop.getByRole('link', { name: 'Reports' })).toBeVisible();
  await expect(shop.getByRole('link', { name: 'Statements' })).toHaveCount(0);
  await shop.goto('/books');                                                               // the address does not open it either
  await expect(shop.getByRole('heading', { name: 'Statements' })).toHaveCount(0);
  await expect(shop).toHaveURL(/\/$/);

  // ---- the shop admin orders stock; the warehouse edits and approves one request and rejects another
  await shop.getByRole('link', { name: 'Order stock' }).click();
  await shop.getByRole('button', { name: 'New request' }).click();
  await shop.getByLabel('Quantity Shea body lotion 400 ml').fill('2');
  await shop.getByLabel('Quantity Matte lipstick').fill('1');
  await shop.fill('#reqnote', 'For the weekend');
  await shop.click('#reqsend');
  await expect(shop.getByText('REQ-0001 sent to the warehouse')).toBeVisible();
  await shop.getByRole('button', { name: 'New request' }).click();
  await shop.getByLabel('Quantity Matte lipstick').fill('3');
  await shop.click('#reqsend');
  await expect(shop.getByText('REQ-0002 sent to the warehouse')).toBeVisible();
  await expect(shop.locator('.card', { hasText: 'REQ-0001' })).toContainText('Waiting for the warehouse');
  await op.getByRole('link', { name: 'Requests' }).click();
  await expect(op.locator('tr.reqrow')).toHaveCount(2);
  await op.getByRole('button', { name: 'Edit REQ-0001' }).click();
  await op.locator('.modal').getByLabel('Quantity Shea body lotion 400 ml').fill('1');
  await op.click('#reqapprove');
  await expect(op.locator('.modal .lerr')).toContainText('Write a short reason');
  await op.fill('#reqreason', 'Only one carton for now');
  await op.click('#reqapprove');
  await expect(op.getByText(/REQ-0001 approved: DEL-\d{4} is on its way to SIM Beauté Gombe/)).toBeVisible();
  await op.getByRole('button', { name: 'Reject REQ-0002' }).click();
  await op.fill('#reqwhy', 'Lipsticks are on order from the supplier');
  await op.click('#reqreject');
  await expect(op.locator('tr.reqrow')).toHaveCount(0);
  await shop.reload();
  const req1 = shop.locator('.card', { hasText: 'REQ-0001' });
  await expect(req1).toContainText('Approved with changes'); await expect(req1).toContainText('Only one carton for now');
  await expect(shop.locator('.card', { hasText: 'REQ-0002' })).toContainText('Lipsticks are on order from the supplier');
  await expect(req1).toContainText(/DEL-\d{4}/);
  const reqDel = (await req1.innerText()).match(/DEL-\d{4}/)![0];
  await shop.getByRole('link', { name: 'Deliveries' }).click();
  await shop.locator('.card', { hasText: reqDel }).getByRole('button', { name: 'Receive' }).click();
  await shop.getByRole('button', { name: 'Approve and add to shop stock' }).click();
  await expect(shop.getByText(`${reqDel} received: 72 of 72 units`)).toBeVisible();     // 1 carton of 24 + 1 carton of 48

  // ---- the shop admin changes a line's unit, deletes an invoice and prints a stock count sheet
  await openInvoices(shop);                                                                 // locked again since the shop admin left the tab
  await shop.locator('tr', { hasText: noWalk }).getByTitle('Edit invoice').click();
  await shop.locator('.modal select[data-eu="0"]').selectOption({ label: 'dzn (12)' });
  await shop.locator('.modal input[data-eq="0"]').fill('2');
  await expect(shop.locator('.modal')).toContainText('New total 324 900 CDF');      // 2 dozen at 162 450 CDF instead of 1 carton
  await shop.fill('#ereason', 'Customer took 2 dozen');
  await shop.getByRole('button', { name: 'Save changes' }).click();
  await expect(shop.getByText('Invoice updated')).toBeVisible();
  await expect(shop.locator('tr', { hasText: noWalk })).toContainText('324 900 CDF');
  await shop.locator('tr', { hasText: noPapa }).getByTitle('Delete invoice').click();
  await shop.fill('#dreason', 'Customer cancelled');
  await shop.click('#delbtn');
  await expect(shop.getByText(`Invoice ${noPapa} deleted`)).toBeVisible();
  await expect(shop.locator('main table.t tbody tr')).toHaveCount(2);
  await shop.getByRole('link', { name: 'Stock', exact: true }).click();
  await expect(shop.locator('tr', { hasText: 'Shea body lotion' })).toContainText('68');     // 38 + 24 requested + the 6 pcs of the deleted invoice
  await shop.getByRole('button', { name: 'Print stock count sheet' }).click();
  const sheet = (await prints(shop)).at(-1)!;
  expect(sheet).toContain('Stock count sheet'); expect(sheet).toContain('Shea body lotion'); expect(sheet).toContain('Counted');

  // ---- the Admin enters the supplier's bill, pays it, and the trial balance agrees
  await admin.getByRole('link', { name: 'Goods in' }).click();
  await admin.locator('tr', { hasText: 'GRN-0001' }).getByRole('button', { name: 'Enter bill' }).click();
  await admin.fill('#bno', 'F-1001'); await admin.fill('#bamt', '160');
  await admin.getByRole('button', { name: 'Save bill' }).click();
  await expect(admin.getByText(/Bill F-1001 entered/)).toBeVisible();
  await admin.getByRole('link', { name: 'Accounts' }).click();
  await admin.getByRole('button', { name: 'Bills & payables' }).click();
  await expect(admin.locator('tr', { hasText: 'F-1001' })).toContainText('$160.00');
  await admin.locator('tr', { hasText: 'Beauté Import SARL' }).getByRole('button', { name: 'Pay' }).click();
  await admin.locator('.modal .vamt').nth(0).fill('100'); await admin.locator('.modal .vamt').nth(1).fill('100');
  await admin.getByRole('button', { name: 'Oldest bills first' }).click();
  await admin.getByRole('button', { name: 'Save voucher' }).click();
  await expect(admin.getByText(/Payment PAY-00001 saved/)).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'F-1001' })).toContainText('$60.00');
  await admin.getByRole('button', { name: 'Trial balance' }).click();
  const last = admin.locator('#tb tr').last().locator('td');
  await expect(last.nth(1)).toHaveText(/\$[\d,.]+/);                 // Total | Dr | Cr
  expect(await last.nth(1).innerText()).toBe(await last.nth(2).innerText());

  // ---- returns to the supplier: the warehouse sends 6 pcs back, the Admin settles against the bill
  await op.getByRole('link', { name: 'Goods in' }).click();
  await op.click('#rtsbtn');
  await op.selectOption('#rsup', { label: 'Beauté Import SARL' }); await op.selectOption('#rreason2', 'Damaged');
  const rrow = op.locator('.modal tr', { hasText: 'Shea body lotion' });
  await rrow.locator('select').selectOption('pcs'); await rrow.locator('input').fill('6');
  await op.getByRole('button', { name: 'Send back and print' }).click();
  await expect(op.getByText(/RTS-0001: 6 units sent back to Beauté Import SARL/)).toBeVisible();
  const rnote = (await prints(op)).at(-1)!;
  expect(rnote).toContain('Return to supplier'); expect(rnote).toContain('RTS-0001'); expect(rnote).toContain('Damaged');
  await expect(op.locator('#rtslist tr', { hasText: 'RTS-0001' })).toContainText('Open');
  await expect(op.locator('#rtslist')).not.toContainText('$');                                  // no costs for the warehouse
  await admin.getByRole('link', { name: 'Goods in' }).click();
  await admin.locator('#rtslist tr', { hasText: 'RTS-0001' }).getByRole('button', { name: 'Settle' }).click();
  await admin.fill('#ramt', '10'); await admin.selectOption('#rbill', { index: 1 });
  await admin.locator('.modal').getByRole('button', { name: 'Settle', exact: true }).click();
  await expect(admin.getByText('RTS-0001 settled with Beauté Import SARL')).toBeVisible();
  await expect(admin.locator('#rtslist tr', { hasText: 'RTS-0001' })).toContainText('Settled');
  await admin.getByRole('link', { name: 'Accounts' }).click();
  await admin.getByRole('button', { name: 'Bills & payables' }).click();
  await expect(admin.locator('tr', { hasText: 'F-1001' })).toContainText('$50.00');             // 60 - 10 credited
  // ---- a bill that charges for more than arrived: the difference is claimed from the supplier
  await op.getByRole('link', { name: 'Goods in' }).click();
  await op.getByRole('button', { name: 'Receive from supplier' }).click();
  await op.selectOption('#gsup', { label: 'Beauté Import SARL' });
  await op.fill('#pscan', 'SK-101'); await op.press('#pscan', 'Enter');                            // the item code (or a barcode) finds the item
  const gq = op.getByLabel('Quantity Shea body lotion 400 ml');
  await expect(gq).toBeFocused(); await expect(gq).toHaveValue('1');
  await expect(op.locator('.modal .plist tr.on')).toContainText('Shea body lotion');
  const grow = op.locator('.modal tr', { hasText: 'Shea body lotion' });
  await grow.locator('select').selectOption('pcs'); await gq.fill('10'); await gq.press('Enter');
  await expect(op.locator('#pscan')).toBeFocused();                                              // Enter goes back to the scan box
  await expect(op.locator('#picked')).toContainText('10 pcs');
  await op.getByRole('button', { name: 'Add to store stock' }).click();
  await expect(op.getByText('GRN-0002 saved: 10 units added')).toBeVisible();
  await admin.getByRole('link', { name: 'Goods in' }).click(); await admin.reload();          // the list refreshes every 30 s; reload to see it now
  await admin.locator('tr', { hasText: 'GRN-0002' }).getByRole('button', { name: 'Enter bill' }).click();
  await admin.fill('#bno', 'F-1002'); await admin.fill('#bamt', '40');
  await admin.getByLabel('Billed Shea body lotion 400 ml').fill('12');
  await expect(admin.locator('.modal')).toContainText('Billed but not received: 2 Shea body lotion');
  await admin.getByRole('button', { name: 'Save bill' }).click();
  await expect(admin.getByText(/Bill F-1002 entered.*RTS-0002: billed but not received/)).toBeVisible();
  await expect(admin.locator('#rtslist tr', { hasText: 'RTS-0002' })).toContainText('Billed, not received');

  // ---- supermarket switches: walk-in sales without a name and barcode scanning
  await admin.getByRole('link', { name: 'Settings' }).click();
  await expect(admin.locator('#og-selling')).toContainText('0 of 2 on');                   // the options come in groups that open and close
  await expect(admin.locator('#s-customer_optional')).toBeHidden();
  await openGroup(admin, 'selling'); await openGroup(admin, 'scanning');
  await admin.check('#s-customer_optional'); await admin.check('#s-barcode');
  await expect(admin.locator('#og-selling')).toContainText('1 of 2 on');
  await admin.getByRole('button', { name: 'Save settings' }).click();
  await expect(admin.getByText('Settings saved')).toBeVisible();
  await admin.getByRole('link', { name: 'Inventory' }).click();
  await admin.locator('tr', { hasText: 'Shea body lotion' }).getByTitle('Edit item and prices').click();
  await admin.fill('#ibar0', '6001234567890');
  await admin.click('#addbar'); await admin.fill('#ibar1', '6009998887776');                    // a second barcode for the same article
  await admin.getByRole('button', { name: 'Save item' }).click();
  await expect(admin.getByText('Item saved')).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'Shea body lotion' })).toContainText('6001234567890, 6009998887776');
  // the warehouse scans at goods in: the item is found with 1 filled in, the count is typed; a scan into the quantity box adds 1
  await op.goto('/goods-in');
  await op.getByRole('button', { name: 'Receive from supplier' }).click();
  await op.fill('#pscan', '6009998887776'); await op.press('#pscan', 'Enter');
  const sq = op.getByLabel('Quantity Shea body lotion 400 ml');
  await expect(sq).toBeFocused(); await expect(sq).toHaveValue('1');
  await op.keyboard.type('4'); await op.keyboard.press('Enter');
  await expect(op.locator('#pscan')).toBeFocused();
  await sq.fill('46001234567890'); await sq.press('Enter');                                       // the scanner typed into the quantity box
  await expect(sq).toHaveValue('5');
  await expect(op.locator('#picked')).toContainText('5 ctn (120 pcs)');
  await expect(sq).toBeFocused();                                                                // the cursor is back in the quantity box
  await op.fill('#pscan', '9876543210'); await op.press('#pscan', 'Enter');
  await expect(op.locator('.modal')).toContainText('No item has the barcode 9876543210');
  await op.locator('.modal footer').getByRole('button', { name: 'Cancel' }).click();             // nothing received
  await shop.goto('/till');
  await expect(shop.locator('#cust')).toHaveAttribute('placeholder', 'Customer name (optional)');
  await shop.fill('#scan', '6009998887776'); await shop.press('#scan', 'Enter');               // the second barcode scans too
  await expect(shop.locator('.line', { hasText: 'Shea body lotion' })).toContainText('pcs');
  await expect(shop.locator('#scan')).toHaveValue('');
  await shop.fill('#scan', '6001234567890'); await shop.press('#scan', 'Enter');               // scanned again: the same line, highlighted
  await expect(shop.locator('#cart .line')).toHaveCount(1);
  await expect(shop.locator('#cart .line.on')).toContainText('Shea body lotion');
  await expect(shop.locator('#cart .line.on .qty input')).toHaveValue('2');
  await shop.locator('#cart .line.on').getByLabel('One less').click();
  await expect(shop.locator('#cart .line.on .qty input')).toHaveValue('1');
  // a quantity can be typed: Enter goes back to the search box
  await shop.locator('#cart .line.on .qty input').fill('24'); await shop.locator('#cart .line.on .qty input').press('Enter');
  await expect(shop.locator('#cart .line.on .qty input')).toHaveValue('24'); await expect(shop.locator('#scan')).toBeFocused();
  await shop.locator('#cart .line.on').getByLabel('One less').click();
  await shop.locator('#cart .line.on .qty input').fill('1'); await shop.locator('#cart .line.on .qty input').press('Enter');
  await expect(shop.locator('#cart .line.on .qty input')).toHaveValue('1');
  await shop.fill('#scan', '9999999999'); await shop.press('#scan', 'Enter');
  await expect(shop.getByText('No item has the barcode 9999999999')).toBeVisible();
  // park the sale, serve nobody, and bring it back
  await shop.click('#park');
  await expect(shop.getByText('Sale for Walk-in parked')).toBeVisible();
  await expect(shop.locator('#cart .line')).toHaveCount(0);
  await expect(shop.locator('#parked')).toContainText('1');
  await shop.click('#parked');
  await shop.locator('.modal').getByRole('button', { name: 'Resume the sale for Walk-in' }).click();
  await expect(shop.locator('#cart .line.on')).toContainText('Shea body lotion');
  await expect(shop.locator('#parked')).toHaveCount(0);
  await shop.getByRole('button', { name: 'Take cash and print' }).click();
  await expect(shop.getByText(/Sale GOM-T\d-\d+ for Walk-in done/)).toBeVisible();
  expect((await prints(shop)).at(-1)).not.toContain('Customer:');
  // ---- a till operator's discount: the Discount button is locked until the Admin gives the Discount passcode.
  // The invoice prints at the till with the discount; the shop admin approves it as printed and nothing prints again
  await till.goto('/till');
  await till.fill('#cust', 'Maman Remise'); await till.press('#cust', 'Enter');
  await till.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await till.locator('.ubtn', { hasText: 'pcs' }).first().click();
  await till.click('#discbtn');
  await expect(till.locator('.modal')).toContainText('Discount is locked');
  await till.fill('#dcode', '5566'); await till.click('#dcodebtn');
  await expect(till.locator('.modal')).toContainText('No passcode has been set yet. Ask the Admin for one');
  await admin.goto('/users');
  await admin.locator('tr', { hasText: 'till.gombe' }).getByTitle('Passcode: discount on an invoice').click();
  await admin.fill('#pc-discount', '5566'); await admin.click('#pcsave');
  await expect(admin.getByText('Passcode saved. Give it to Grace Mbuyi.')).toBeVisible();
  await till.fill('#dcode', '1111'); await till.click('#dcodebtn');
  await expect(till.locator('.modal')).toContainText('Wrong passcode');
  await expect(till.locator('#disc-pct')).toHaveCount(0);
  await till.fill('#dcode', '5566'); await till.click('#dcodebtn');
  await till.fill('#disc-pct', '10'); await till.click('#dapply');
  await expect(till.locator('.sumrows')).toContainText('Discount 10%');
  await expect(till.locator('.grand')).toContainText('12 820 CDF');                        // 14 250 less 1 430
  await till.getByRole('button', { name: 'Print invoice and send for approval' }).click();
  await expect.poll(async () => (await prints(till)).length).toBeGreaterThan(0);
  const discInv = (await prints(till)).at(-1)!;
  expect(discInv).toContain('Customer: MAMAN REMISE'); expect(discInv).toMatch(/12[ ,.]?820/); expect(discInv).toMatch(/1[ ,.]?430/);
  await till.fill('#cust', 'Next customer'); await till.press('#cust', 'Enter');             // the next invoice is locked again
  await till.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await till.locator('.ubtn', { hasText: 'pcs' }).first().click();
  await till.click('#discbtn');
  await expect(till.locator('.modal')).toContainText('Discount is locked');
  await till.locator('.modal footer').getByRole('button', { name: 'Cancel' }).click();
  await shop.goto('/till');
  const rcard = shop.locator('.review .rcard', { hasText: 'Maman Remise' });
  await expect(rcard).toContainText('12 820 CDF', { timeout: 30000 });
  await expect(rcard).toContainText('discount 1 430 CDF');
  const printedDisc = (await prints(shop)).length;
  await rcard.getByRole('button', { name: 'Approve order for Maman Remise' }).click();
  await expect(shop.getByText(/Invoice GOM-T\d-\d+ for Maman Remise approved, 12 820 CDF\. Sale complete, nothing to print/)).toBeVisible();
  expect((await prints(shop)).length).toBe(printedDisc);
  // ---- the till operator sells directly once the Admin allows it
  await admin.getByRole('link', { name: 'Settings' }).click();
  await openGroup(admin, 'selling'); await openGroup(admin, 'payment');
  await admin.check('#s-till_sells'); await admin.check('#s-cash_change');
  await admin.getByRole('button', { name: 'Save settings' }).click();
  await expect(admin.getByText('Settings saved')).toBeVisible();
  await till.goto('/till');
  await expect(till.locator('#cust')).toHaveAttribute('placeholder', 'Customer name (optional)');  // the till has loaded the new settings
  await till.fill('#scan', '6001234567890'); await till.press('#scan', 'Enter');
  await expect(till.locator('.line', { hasText: 'Shea body lotion' })).toBeVisible();
  await expect(till.getByRole('button', { name: 'Send to shop admin for approval' })).toHaveCount(0);
  await till.getByRole('button', { name: 'Take payment' }).click();                              // the payment window
  const payw = till.locator('.modal');
  await expect(payw).toContainText('14 250 CDF');
  await expect(payw.getByRole('button', { name: 'Take cash and print' })).toBeDisabled();        // the cash received comes first
  await till.fill('#cashin', '100');
  await expect(till.locator('#cashchange')).toContainText('Not enough cash');
  await till.fill('#cashin', '6001234567890');                                                   // a barcode scanned into the box
  await expect(till.locator('#cashchange')).toContainText('Check the amount');
  await expect(payw.getByRole('button', { name: 'Take cash and print' })).toBeDisabled();
  await till.fill('#cashin', '20000');
  await expect(till.locator('#cashchange')).toContainText('Change to give');
  await expect(till.locator('#cashchange')).toContainText('5 750 CDF');                          // 20 000 - 14 250
  await payw.getByRole('button', { name: 'Take cash and print' }).click();
  await expect(till.getByText(/Sale GOM-T\d-\d+ for Walk-in done, 14 250 CDF\. Change 5 750 CDF/)).toBeVisible();
  const cashRcpt = (await prints(till)).at(-1)!;
  expect(cashRcpt).toContain('Grace Mbuyi'); expect(cashRcpt).toMatch(/Cash received\s*20,000\.00/); expect(cashRcpt).toMatch(/Change\s*5,750\.00/);
  // ---- payment in USD: $20 for 14 250 CDF at 2 850, change given as whole dollars
  await admin.getByRole('link', { name: 'Settings' }).click();
  await openGroup(admin, 'payment');
  await admin.check('#s-usd_pay');
  await Promise.all([admin.waitForResponse((r) => r.url().includes('/rpc/save_settings') && r.ok()), admin.getByRole('button', { name: 'Save settings' }).click()]);
  await openTill(till);
  await till.fill('#scan', '6001234567890'); await till.press('#scan', 'Enter');
  await till.getByRole('button', { name: 'Take payment' }).click();
  await expect(till.locator('#usddue')).toHaveText('$5.00');                                     // 14 250 / 2 850
  await till.fill('#cashusd', '20');
  await expect(till.locator('#cashchange')).toContainText('42 750 CDF');                         // 57 000 - 14 250
  await till.click('#dollarsback');
  await expect(till.locator('#cashchange')).toContainText('$15 + 0 CDF');
  await till.locator('.modal').getByRole('button', { name: 'Take cash and print' }).click();
  await expect(till.getByText(/Sale GOM-T\d-\d+ for Walk-in done, 14 250 CDF\. Change \$15 \+ 0 CDF/)).toBeVisible();
  const usdRcpt = (await prints(till)).at(-1)!;
  expect(usdRcpt).toMatch(/Paid USD\s*20\.00/); expect(usdRcpt).toMatch(/Change\s*\$15 \+ 0\.00/); expect(usdRcpt).toContain('1 USD = 2850 CDF');

  // ---- selling directly, the till operator gives a discount with the same passcode: 1 250 CDF off 14 250
  await openTill(till);
  await till.fill('#scan', '6001234567890'); await till.press('#scan', 'Enter');
  await till.click('#discbtn');
  await till.fill('#dcode', '5566'); await till.click('#dcodebtn');
  await till.fill('#disc-amt', '1250'); await till.click('#dapply');
  await till.getByRole('button', { name: 'Take payment' }).click();
  await expect(till.locator('.modal')).toContainText('13 000 CDF');
  await till.fill('#cashin', '13000');
  await till.locator('.modal').getByRole('button', { name: 'Take cash and print' }).click();
  await expect(till.getByText(/Sale GOM-T\d-\d+ for Walk-in done, 13 000 CDF/)).toBeVisible();
  await expect(till.locator('.pill')).toContainText('all synced', { timeout: 40000 });      // the server took the discount

  // ---- one copy of each invoice: the Admin turns it on in Settings, the next sale prints the customer copy only
  await admin.getByRole('link', { name: 'Settings' }).click();
  await openGroup(admin, 'printing');
  await expect(admin.locator('#s-one_copy')).not.toBeChecked();                           // off by default: two copies
  await admin.check('#s-one_copy');
  await Promise.all([admin.waitForResponse((r) => r.url().includes('/rpc/save_settings') && r.ok()), admin.getByRole('button', { name: 'Save settings' }).click()]);
  await shop.goto('/till');
  await shop.fill('#cust', 'One copy customer'); await shop.press('#cust', 'Enter');
  await shop.locator('.ptile', { hasText: 'Shea body lotion' }).click();
  await shop.locator('.ubtn', { hasText: 'pcs' }).first().click();
  const before1 = (await prints(shop)).length;
  await shop.getByRole('button', { name: 'Take payment' }).click();
  await shop.fill('#cashin', '20000');
  await shop.locator('.modal').getByRole('button', { name: 'Take cash and print' }).click();
  await expect.poll(async () => (await prints(shop)).length).toBe(before1 + 1);
  const oneCopy = (await prints(shop)).at(-1)!;
  expect(oneCopy).toContain('Copie client'); expect(oneCopy).not.toContain('Copie magasin');
  await expect(shop.locator('.pill')).toContainText('all synced', { timeout: 40000 });
  await openInvoices(shop);
  await expect(shop.locator('main tr', { hasText: 'One copy customer' })).toContainText('1 copy');
  await admin.getByRole('link', { name: 'Settings' }).click();
  await openGroup(admin, 'printing');
  await admin.uncheck('#s-one_copy');
  await Promise.all([admin.waitForResponse((r) => r.url().includes('/rpc/save_settings') && r.ok()), admin.getByRole('button', { name: 'Save settings' }).click()]);

  // ---- two rates: the internal rate for expenses, the sales rate for item prices (changed from the Items page)
  await admin.getByRole('link', { name: 'Settings' }).click();
  await expect(admin.locator('#sbook')).toHaveValue('2850');
  await admin.fill('#sbook', '2950');
  await admin.getByRole('button', { name: 'Save settings' }).click();
  await expect(admin.getByText('Settings saved').first()).toBeVisible();
  await admin.getByRole('link', { name: 'Upkeep' }).click();
  const amt = admin.locator('.field', { hasText: 'Amount' });
  await amt.locator('input').fill('29500'); await amt.locator('select').selectOption('FC');
  await expect(amt).toContainText('= $10.00');                                          // 29 500 / 2 950, the internal rate
  await admin.getByRole('link', { name: 'Inventory' }).click();
  await expect(admin.locator('#salesrate')).toContainText('2 850 CDF');
  await admin.click('#salesrate'); await admin.fill('#srnew', '3000');
  await admin.getByRole('button', { name: 'Save rate' }).click();
  await expect(admin.getByText('Sales rate is now 1 USD = 3 000 CDF')).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'Shea body lotion' })).toContainText('15 000 CDF');   // $5 a pc at 3 000
  await admin.getByRole('link', { name: 'Settings' }).click();
  await expect(admin.locator('#srate')).toHaveValue('3000'); await expect(admin.locator('#sbook')).toHaveValue('2950');

  // ---- the sales on the Shop Admin's screens stop at 347 USD a sale: 3 cartons (324 USD at 3 000) show, 4 cartons (432 USD) do not.
  // The Invoices tab, opened with its passcode, lists both and edits either; the shift end report, with its passcode, has both; the Admin sees both
  // a shift end report closes the shift: print one now, so the next shift holds only the two sales below
  await shop.getByRole('link', { name: 'Reports' }).click();
  await shop.getByRole('button', { name: 'Today' }).click();
  await shop.getByRole('button', { name: 'Print day end report' }).click();
  await expect(shop.locator('#slipshift')).toContainText('New: shift 2, sales since');
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  await expect(shop.locator('#slips')).toContainText('Shift End Report');
  await expect(shop.locator('#slips')).toContainText('All tills');
  const v2 = await slipValue(shop, 'Invoice Value CDF');                                    // from shift 2, one line with the day's total
  expect(await slipValue(shop, 'Total of the day')).toBe(v1 + v2);
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();
  for (const [cust, cartons] of [['Within the limit', 3], ['Above the limit', 4]] as const) {
    await shop.goto('/till');
    await shop.fill('#cust', cust); await shop.press('#cust', 'Enter');
    await shop.locator('.ptile', { hasText: 'Shea body lotion' }).click();
    await shop.locator('.ubtn', { hasText: 'carton' }).first().click();
    await shop.getByLabel('Quantity of Shea body lotion 400 ml').fill(String(cartons)); await shop.getByLabel('Quantity of Shea body lotion 400 ml').press('Enter');
    await shop.getByRole('button', { name: 'Take payment' }).click();
    await expect(shop.locator('.modal')).toContainText(cartons === 3 ? '972 000 CDF' : '1 296 000 CDF');
    await shop.fill('#cashin', '1300000');
    await shop.locator('.modal').getByRole('button', { name: 'Take cash and print' }).click();
    await expect(shop.getByText('Scan or tap an item to add it')).toBeVisible();
    await expect(shop.locator('.pill')).toContainText('all synced', { timeout: 40000 });
  }
  await openInvoices(shop);
  await expect(shop.locator('main tr', { hasText: 'Within the limit' })).toContainText('972 000 CDF');
  await expect(shop.locator('main tr', { hasText: 'Above the limit' })).toContainText('1 296 000 CDF');
  await shop.locator('tr', { hasText: 'Above the limit' }).getByTitle('Edit invoice').click();   // edited as usual
  await shop.fill('#ereason', 'Customer asked for the dozen price');
  await shop.locator('.modal [data-eq="0"]').fill('5');
  await shop.getByRole('button', { name: 'Save changes' }).click();
  await expect(shop.getByText('Invoice updated')).toBeVisible();
  await expect(shop.locator('main tr', { hasText: 'Above the limit' })).toContainText('1 620 000 CDF');
  // on screen the day's figures stop at the shop limit, and say so rather than passing for the day's takings
  await shop.getByRole('link', { name: 'Reports' }).click();
  await shop.getByRole('button', { name: 'Today' }).click();
  await expect(shop.locator('.kpi', { hasText: 'Sales, VAT included' })).toContainText('up to the shop limit');
  await expect(shop.locator('main')).toContainText("These figures stop at the shop's limit");
  await expect(shop.locator('main tr', { hasText: 'Above the limit' })).toHaveCount(0);
  const kpiCdf = async () => Number((await shop.locator('.kpi', { hasText: 'Sales, VAT included' }).innerText()).replace(/\u202f|\u00a0/g, ' ').match(/([\d ]+) CDF/)![1].replace(/\D/g, ''));
  expect(await kpiCdf()).toBeLessThanOrEqual(347 * 3000);                                 // 347 USD at the sales rate of 3 000
  const shown = Number(/(\d+) invoices/.exec(await shop.locator('.kpi', { hasText: 'Sales, VAT included' }).innerText())![1]);
  // the shift end report starts fresh after the last one: shift 3 has the two sales, also the one above the limit
  const total = async () => Number(/Total Invoice\s*:\s*(\d+)/.exec(await shop.locator('#slips').innerText())![1]);
  await shop.getByRole('button', { name: 'Print day end report' }).click();
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  await expect(shop.locator('#slips')).toContainText('Shift End Report');
  await expect(shop.locator('#slips')).toContainText(/Shift\s*:\s*3,/);
  expect(await slipValue(shop, 'Total of the day')).toBe(v1 + v2 + await slipValue(shop, 'Invoice Value CDF'));   // the three slips added up
  expect(await total()).toBe(2);
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();
  await expect(shop.locator('.kpi', { hasText: 'Sales, VAT included' })).toContainText(`${shown} invoices`);   // printing a shift does not change the day
  // printed again: the same shift 3, marked as a copy
  await shop.getByRole('button', { name: 'Print day end report' }).click();
  await expect(shop.locator('#slipshift')).toContainText('New: shift 4');
  await expect(shop.locator('#slipshift option').nth(1)).toContainText('Print again: shift 3');
  await shop.selectOption('#slipshift', { index: 1 });
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  await expect(shop.locator('#slips')).toContainText(/Shift\s*:\s*3,.*\(copy\)/);
  expect(await total()).toBe(2);
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();
  // one till only: its own shift 1, since the start of the day
  await shop.getByRole('button', { name: 'Print day end report' }).click();
  const tillLabel = (await shop.locator('#sliptill option').nth(1).innerText()).trim();
  await shop.selectOption('#sliptill', { index: 1 });
  await expect(shop.locator('#slipshift')).toContainText('New: shift 1, sales since the start of the day');
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  await expect(shop.locator('#slips')).toContainText(tillLabel);
  await expect(shop.locator('#slips')).toContainText(/Shift\s*:\s*1,/);
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();
  await shop.getByRole('link', { name: 'Invoices' }).click();                              // locked again, and the search does not find it
  await expect(shop.locator('#invlock')).toBeVisible();
  await admin.getByRole('link', { name: 'Reports' }).click();
  await admin.getByRole('button', { name: 'Today' }).click();
  await expect(admin.locator('main tr', { hasText: 'Within the limit' })).toBeVisible();
  await expect(admin.locator('main tr', { hasText: 'Above the limit' })).toContainText('1 620 000 CDF');

  // ---- a dollar is worth the internal rate (2 950), not the sales rate (3 000): the Francs on top are collected.
  // Close the shift first, so the next shift end report holds only the dollar sale.
  await shop.getByRole('link', { name: 'Reports' }).click();
  await shop.getByRole('button', { name: 'Today' }).click();
  await shop.getByRole('button', { name: 'Print day end report' }).click();
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  await expect(shop.locator('#slips')).toContainText('Shift End Report');
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();
  await openTill(till);                                                                // the till picks up the rates
  await till.fill('#scan', '6001234567890'); await till.press('#scan', 'Enter');
  await till.getByRole('button', { name: 'Take payment' }).click();
  await expect(till.locator('.modal')).toContainText('1 USD = 2 950 CDF');                 // the internal rate, not 3 000
  await till.fill('#cashusd', '5');
  await expect(till.locator('#cashchange')).toContainText('Still to pay');                 // $5 at 2 950 is 14 750 of 15 000
  await expect(till.locator('#cashchange')).toContainText('250 CDF');
  await till.fill('#cashin', '250');
  await expect(till.locator('#cashchange')).toContainText('Change to give');
  await till.locator('.modal').getByRole('button', { name: 'Take cash and print' }).click();
  await expect(till.getByText(/Sale GOM-T\d-\d+ for Walk-in done, 15 000 CDF/)).toBeVisible();
  const fxRcpt = (await prints(till)).at(-1)!;
  expect(fxRcpt).toMatch(/Paid USD\s*5\.00/); expect(fxRcpt).toMatch(/Paid CDF\s*250/); expect(fxRcpt).toContain('1 USD = 2950 CDF');
  await expect(till.locator('.pill')).toContainText('all synced', { timeout: 40000 });
  // the shift end report now shows the 250 CDF that used to vanish
  await shop.getByRole('link', { name: 'Reports' }).click();
  await shop.getByRole('button', { name: 'Today' }).click();
  await shop.getByRole('button', { name: 'Print day end report' }).click();
  await shop.fill('#slipcode', '7735'); await shop.click('#slipbtn');
  const fxSlip = await shop.locator('#slips').innerText();
  expect(Number(/Collected USD\s*:\s*([\d.]+)/.exec(fxSlip)![1])).toBe(5);
  expect(Number(/Collected CDF\s*:\s*([\d.]+)/.exec(fxSlip)![1])).toBe(250);
  expect(Number(/Invoice Value CDF\s*:\s*([\d.]+)/.exec(fxSlip)![1])).toBe(15000);
  await shop.locator('.modal footer').getByRole('button', { name: 'Close' }).click();

  // ---- no central store: goods from a supplier go straight into a shop, and the store-to-shop tabs go away
  await admin.getByRole('link', { name: 'Settings' }).click();
  await openGroup(admin, 'stock');
  await expect(admin.locator('#s-no_warehouse')).not.toBeChecked();                       // off by default: the store is used
  await admin.check('#s-no_warehouse');
  await Promise.all([admin.waitForResponse((r) => r.url().includes('/rpc/save_settings') && r.ok()), admin.getByRole('button', { name: 'Save settings' }).click()]);
  await expect(admin.locator('nav.nav').getByRole('link', { name: 'Deliveries' })).toHaveCount(0);
  await expect(admin.locator('nav.nav').getByRole('link', { name: 'Requests' })).toHaveCount(0);
  await expect(admin.locator('nav.nav').getByRole('link', { name: 'Returns' })).toHaveCount(0);
  await admin.goto('/deliveries');                                                        // nor can the address open it
  await expect(admin.getByRole('heading', { name: 'Deliveries to shops' })).toHaveCount(0);
  await admin.getByRole('link', { name: 'Inventory' }).click();
  await expect(admin.locator('main thead')).toContainText('In shops');                    // the quantity is what the shops hold
  await admin.getByRole('button', { name: 'Receive from supplier' }).click();
  await admin.selectOption('#gsup', { label: 'Beauté Import SARL' });
  await admin.getByLabel('Quantity Shea body lotion 400 ml').fill('3');
  await admin.getByRole('button', { name: /Add to shop stock/ }).click();
  await expect(admin.locator('.modal .lerr')).toContainText('Choose the shop');
  await admin.selectOption('#gshop', { label: 'SIM Beauté Limete' });
  await admin.getByRole('button', { name: /Add to shop stock/ }).click();
  await expect(admin.getByText(/GRN-\d+ saved: 72 units added to SIM Beauté Limete/)).toBeVisible();
  await admin.getByRole('link', { name: 'Shop stock' }).click();                          // the goods are in that shop, not the store
  await admin.locator('.toolbar select').selectOption({ label: 'SIM Beauté Limete' });
  await expect(admin.locator('main tr', { hasText: 'Shea body lotion' })).toContainText('72');
  await admin.getByRole('link', { name: 'Goods in' }).click();
  await expect(admin.locator('main tr').filter({ hasText: 'Beauté Import SARL' }).first()).toContainText('into SIM Beauté Limete');
  // the shop admin loses the store-to-shop tabs too
  await shop.goto('/');
  await expect(shop.locator('nav.nav').getByRole('link', { name: 'Order stock' })).toHaveCount(0);
  await expect(shop.locator('nav.nav').getByRole('link', { name: 'Till' })).toBeVisible();
  // back on: the tabs return and goods arrive in the store again
  await admin.getByRole('link', { name: 'Settings' }).click();
  await openGroup(admin, 'stock');
  await admin.uncheck('#s-no_warehouse');
  await Promise.all([admin.waitForResponse((r) => r.url().includes('/rpc/save_settings') && r.ok()), admin.getByRole('button', { name: 'Save settings' }).click()]);
  await expect(admin.locator('nav.nav').getByRole('link', { name: 'Deliveries' })).toBeVisible();

  // ---- the Admin sees the activity; disabling the till ends its access
  await admin.getByRole('link', { name: 'Activity' }).click();
  await expect(admin.getByText(new RegExp(`Invoice ${noMama} edited`))).toBeVisible();
  await expect(admin.getByText(/Delivery DEL-0002 received/)).toBeVisible();
  await admin.getByRole('link', { name: 'Users' }).click();
  await admin.locator('tr', { hasText: 'till.gombe' }).getByTitle('Disable account').click();
  await expect(admin.getByText('Account disabled')).toBeVisible();
  const { page: again } = await open(browser);
  await signIn(again, 'till.gombe', PW.till);
  await expect(again.getByText('This account is disabled')).toBeVisible();
});
