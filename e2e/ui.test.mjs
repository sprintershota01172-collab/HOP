// 画面の検証（実際のブラウザ・スマートフォンの画面サイズ）
//   npm run test:e2e   （先に npm run build）
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium } from 'playwright';
import { serve } from './serve.mjs';

const DIST = new URL('../dist/pages', import.meta.url).pathname;
const TABS = ['home', 'fp', 'compare', 'loan', 'memo'];
let srv, browser;
const errors = [];

before(async () => {
  srv = await serve(DIST);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  srv?.close();
});

async function open(size = [375, 667], scheme = 'light') {
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
  // 外部の文字（Google Fonts）は検証環境では読めないため、空で返す
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(srv.url);
  await page.waitForSelector('.hero .amount', { timeout: 20000 });
  return { ctx, page };
}

const heroText = (page) => page.$eval('.hero .amount', (e) => e.textContent);
const settle = (page) => page.waitForFunction(() => !document.querySelector('.hero .micro')?.textContent?.includes('再計算中'), null, { timeout: 15000 }).then(() => page.waitForTimeout(400));

async function layoutReport(page) {
  return page.evaluate(() => {
    const iw = innerWidth;
    // 表示中の画面（切り替えの途中で残る前の画面は除く）
    const live = (el) => !el.closest('.pane.out');
    const scrollers = [...document.querySelectorAll('.main .screen, .main .pane')].filter(live);
    const vOverflow = Math.max(0, ...scrollers.map((el) => el.scrollHeight - el.clientHeight));
    const wide = [...document.querySelectorAll('.app *')].filter((el) => {
      if (!live(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > iw + 0.5 && getComputedStyle(el).position !== 'fixed';
    }).map((el) => el.className || el.tagName);
    // 高さが足りずに中身が切れている部品（.fill は残りの高さに合わせて縮む領域）
    const clipped = [...document.querySelectorAll('.main .fill, .main .card')]
      .filter(live)
      .filter((el) => el.scrollHeight - el.clientHeight > 2)
      .map((el) => `${el.className}:${el.scrollHeight - el.clientHeight}`);
    return { vOverflow, docW: document.documentElement.scrollWidth, iw, wide: wide.slice(0, 5), clipped };
  });
}

/** シートの中身が収まっているか（中のページ切り替えも含めて） */
async function sheetOverflow(page) {
  return page.evaluate(() => {
    const sheet = [...document.querySelectorAll('.sheet:not(.closing)')].pop();
    if (!sheet) return 0;
    const els = [sheet.querySelector('.sheet-body'), ...sheet.querySelectorAll('.pane:not(.out)')].filter(Boolean).filter((el) => !el.closest('.pane.out'));
    return Math.max(0, ...els.map((el) => el.scrollHeight - el.clientHeight));
  });
}

describe('スクロールなしのレイアウト', () => {
  const sizes = [[375, 667], [390, 844], [430, 932], [375, 560]];
  for (const size of sizes) {
    for (const scheme of size[0] === 390 ? ['light', 'dark'] : ['light']) {
      it(`${size.join('×')} ${scheme}: 5画面とも縦横にはみ出さない`, async () => {
        const { ctx, page } = await open(size, scheme);
        // 各画面と、その中の切り替え表示
        const views = [
          ['home', []],
          ['fp', []], ['fp', ['年の収支']], ['fp', ['資産の推移']], ['fp', ['資産の推移', '月ごと']], ['fp', ['ライフプランを入力']],
          ['compare', []], ['compare', ['ランキング']],
          ['loan', []], ['loan', ['金利・収入の変化']], ['loan', ['返済予定表']],
          ['memo', []],
        ];
        for (const [t, clicks] of views) {
          await page.click(`nav button:nth-child(${TABS.indexOf(t) + 1})`);
          for (const c of clicks) await page.click(`.screen .seg button:has-text("${c}")`);
          await page.waitForTimeout(450);
          const name = [t, ...clicks].join('/');
          const r = await layoutReport(page);
          assert.ok(r.vOverflow <= 1, `${name}: 縦に ${r.vOverflow}px はみ出し`);
          assert.ok(r.docW <= r.iw, `${name}: 横幅 ${r.docW} > ${r.iw}`);
          assert.deepEqual(r.wide, [], `${name}: 画面外に出る要素`);
          assert.deepEqual(r.clipped, [], `${name}: 中身が切れている部品`);
        }
        await ctx.close();
      });
    }
  }

  it('375×667: ライフプランの入力シート12種がスクロールなしで収まる', async () => {
    const { ctx, page } = await open([375, 667]);
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    const tiles = await page.$$eval('.tile .t', (els) => els.map((e) => e.textContent));
    assert.equal(tiles.length, 12);
    for (const t of tiles) {
      await page.click(`.tile:has-text("${t}")`);
      await page.waitForSelector('.sheet-body');
      await page.waitForTimeout(300);
      const o = await sheetOverflow(page);
      assert.ok(o <= 1, `${t}: ${o}px はみ出し`);
      await page.click('.sheet:not(.closing) .sheet-head .iconbtn');
      await page.waitForTimeout(320);
    }
    await ctx.close();
  });
});

describe('購入時の諸費用と税', () => {
  it('375×667: 住まいの「維持費」「税の優遇」と、諸費用と税の内訳の4ページがスクロールなしで収まる', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("住まい")');
    await page.waitForTimeout(380);
    const sh = () => page.locator('.sheet:not(.closing)').last();
    for (const pg of ['維持費', '税の優遇']) {
      await sh().locator(`.seg button:has-text("${pg}")`).first().click();
      await page.waitForTimeout(420);
      assert.ok((await sheetOverflow(page)) <= 1, pg);
    }
    await sh().locator('button:has-text("購入時の諸費用と税の内訳")').click();
    await page.waitForTimeout(420);
    assert.ok((await sh().locator('td:has-text("登録免許税")').count()) >= 1, '内訳に登録免許税');
    for (const pg of ['諸費用', 'ローン控除', '固定資産税', '手続き']) {
      await sh().locator(`.seg button:has-text("${pg}")`).first().click();
      await page.waitForTimeout(420);
      assert.ok((await sheetOverflow(page)) <= 1, pg);
    }
    await ctx.close();
  });
});

describe('入力・保存・再計算', () => {
  it('収入を変えると推奨予算が変わり、再読み込み後も保持される。表示年を変えても推奨予算は変わらない', async () => {
    const { ctx, page } = await open([390, 844]);
    await settle(page);
    const before = await heroText(page);
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("収入")');
    const input = page.locator('.sheet .field:has-text("手取り月収") input').first();
    await input.fill('40');
    await input.press('Enter');
    await page.click('.sheet-foot .btn.primary');
    await page.click('nav button:nth-child(1)');
    await settle(page);
    const after1 = await heroText(page);
    assert.notEqual(after1, before, '収入の変更が推奨額に反映される');
    // 元に戻す → やり直す
    await page.click('button[aria-label="元に戻す"]');
    await settle(page);
    assert.equal(await heroText(page), before, '元に戻せる');
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("収入")');
    const input2 = page.locator('.sheet .field:has-text("手取り月収") input').first();
    await input2.fill('40');
    await input2.press('Enter');
    await page.click('.sheet-foot .btn.primary');
    await page.click('nav button:nth-child(1)');
    await settle(page);
    assert.equal(await heroText(page), after1);
    // 保存の反映を待って再読み込み
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForSelector('.hero .amount');
    await settle(page);
    assert.equal(await heroText(page), after1, '再読み込みしても同じ');
    // 表示年を変えても推奨額は変わらない
    await page.click('nav button:nth-child(2)');
    for (const q of ['30年後', '老後', '5年後']) await page.click(`.quickyears button:has-text("${q}")`);
    await page.click('.yearbar button[aria-label="次の年"]');
    await page.click('nav button:nth-child(1)');
    await page.waitForTimeout(500);
    assert.equal(await heroText(page), after1, '表示年の変更で推奨額が変わらない');
    await ctx.close();
  });

  it('住宅を登録すると比較とランキングに出る', async () => {
    const { ctx, page } = await open([390, 844]);
    await page.click('nav button:nth-child(3)');
    await page.click('button:has-text("追加")');
    await page.fill('.sheet .field:has-text("物件名") input', 'テスト邸');
    await page.locator('.sheet .field:has-text("物件名") input').press('Enter');
    await page.click('.sheet-foot .btn.primary'); // 価格へ
    const price = page.locator('.sheet .field:has-text("物件価格") input').first();
    await price.fill('3900');
    await price.press('Enter');
    await page.click('.sheet-head .iconbtn');
    await page.click('.seg button:has-text("ランキング")');
    await page.waitForSelector('.item:has-text("テスト邸")', { timeout: 15000 });
    const chip = await page.locator('.item:has-text("テスト邸") .chip').textContent();
    assert.match(chip, /安心|標準|注意|危険/);
    await ctx.close();
  });

  it('メモを追加し、ワンタップ整理で確認事項に分類される', async () => {
    const { ctx, page } = await open([390, 844]);
    await page.click('nav button:nth-child(5)');
    await page.click('.btn.primary:has-text("メモ")');
    await page.fill('#memo-title', '外構の費用');
    await page.fill('#memo-body', '外構は見積もりに含まれる？');
    await page.click('.sheet-foot .btn.primary');
    await page.click('button:has-text("ワンタップ整理")');
    await page.click('.chips button:has-text("確認事項")');
    await page.waitForSelector('.memo:has-text("外構の費用")');
    await ctx.close();
  });

  it('長いメモの内容は欄の中で縦にスクロールして読める', async () => {
    const { ctx, page } = await open([390, 844]);
    await page.click('nav button:nth-child(5)');
    await page.click('.btn.primary:has-text("メモ")');
    const long = Array.from({ length: 60 }, (_, i) => `・${i + 1}行目のメモ`).join('\n');
    await page.fill('#memo-body', long);
    const r = await page.$eval('#memo-body', (el) => {
      const cs = getComputedStyle(el);
      el.scrollTop = 0;
      el.scrollTop = 99999;
      return { overflowY: cs.overflowY, scrollable: el.scrollHeight > el.clientHeight, moved: el.scrollTop > 0 };
    });
    assert.notEqual(r.overflowY, 'hidden', 'メモの内容欄がスクロールを隠していない');
    assert.ok(r.scrollable, '長い内容は欄からはみ出す');
    assert.ok(r.moved, '欄の中で下までスクロールできる');
    await ctx.close();
  });

  it('書き出したデータを貼り付けて読み込むと元に戻る', async () => {
    const { ctx, page } = await open([390, 844]);
    await settle(page);
    const before = await heroText(page);
    await page.click('button[aria-label="データと設定"]');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) } }));
    await page.click('.sheet .btn:has-text("コピー")');
    const json = await page.locator('.sheet textarea[readonly]').inputValue();
    assert.ok(json.includes('"app": "hoppo-san"'));
    // 初期化 → 入力が必要な状態
    await page.click('.sheet .btn.danger:has-text("すべて初期化")');
    await page.click('.sheet .btn.danger:has-text("初期化する")');
    await page.waitForSelector('text=入力が必要です');
    // 貼り付けて読み込む
    await page.click('button[aria-label="データと設定"]');
    await page.click('.sheet .btn:has-text("貼り付けて読む")');
    await page.fill('.sheet textarea:not([readonly])', json);
    await page.click('.sheet .btn:has-text("読み込む")');
    await page.locator('.sheet').last().locator('.btn.primary:has-text("読み込む")').click();
    await page.click('.sheet-head .iconbtn').catch(() => {});
    await page.waitForSelector('.hero .amount');
    await settle(page);
    assert.equal(await heroText(page), before);
    await ctx.close();
  });

  it('空の状態から「かんたん入力」で推奨予算が出て、入力した値が編集画面にそのまま出る', async () => {
    const { ctx, page } = await open([375, 667]);
    await page.click('button:has-text("自分の家計で始める")');
    await page.click('.sheet .btn.danger:has-text("消して入力する")');
    await page.waitForSelector('.sheet h2:has-text("かんたん入力 1/")');
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    const field = (label) => sheet().locator(`.field:has-text("${label}"):not(.pane.out .field)`).first();
    const money = async (label, v) => {
      const inp = field(label).locator('input');
      await inp.fill(v);
      await inp.press('Enter');
    };
    const next = async () => {
      const title = await sheet().locator('h2').textContent();
      await sheet().locator('.sheet-foot .btn.primary').click();
      await page.waitForTimeout(380);
      // 未入力の項目があると1回目は知らせるだけ（もう一度押すと進む）
      if ((await sheet().locator('h2').textContent()) === title) {
        await sheet().locator('.sheet-foot .btn.primary').click();
        await page.waitForTimeout(380);
      }
    };
    // 1 収入
    await field('生まれた年月').locator('select').first().selectOption('1995');
    await money('手取り月収', '35');
    assert.match(await field('手取り月収').locator('.pv').textContent(), /35万円\/月/, '万円の入力が円で確認できる');
    await next();
    // 2 貯蓄
    await money('現金・預金', '500');
    await next();
    // 3 生活費
    await money('食費', '15');
    await next();
    // 4 住まい・購入時期
    await money('家賃', '7');
    await sheet().locator('.seg button:has-text("購入計画")').click();
    await page.waitForTimeout(380);
    await field('購入の予定').locator('select').first().selectOption(String(new Date().getFullYear() + 2));
    // 5〜8 は任意（そのまま進める）
    for (let i = 0; i < 4; i++) await next();
    assert.equal(await sheet().locator('.sheet-foot .btn.primary').textContent(), '結果を見る');
    await sheet().locator('.sheet-foot .btn.primary').click();
    await page.waitForSelector('.hero .amount', { timeout: 20000 });
    await settle(page);
    assert.match(await heroText(page), /\d/);
    assert.equal(await page.locator('text=入力が必要です').count(), 0);

    // あとから編集する画面に、同じ項目名・同じ単位で同じ値が出る
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    const checks = [
      ['収入', '手取り月収', '35'],
      ['貯蓄', '現金・預金', '500'],
      ['生活費', '食費', '15'],
      ['住まい', '家賃', '7', 'いまの住まい'],
    ];
    for (const [tile, label, v, pg] of checks) {
      await page.click(`.tile:has-text("${tile}")`);
      await page.waitForTimeout(380);
      if (pg) {
        await sheet().locator(`.seg button:has-text("${pg}")`).click();
        await page.waitForTimeout(380);
      }
      assert.equal(await field(label).locator('input').inputValue(), v, `${tile}: ${label}`);
      await sheet().locator('.sheet-head .iconbtn').click();
      await page.waitForTimeout(320);
    }
    // 再読み込み後も残っている
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForSelector('.main .pane', { timeout: 20000 });
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("収入")');
    await page.waitForTimeout(380);
    assert.equal(await field('手取り月収').locator('input').inputValue(), '35');
    await ctx.close();
  });

  it('計算の内訳から該当する入力を開いて変えると、その場で予算が変わる', async () => {
    const { ctx, page } = await open([390, 844]);
    await settle(page);
    const before = await heroText(page);
    await page.click('.hero button[aria-label="計算の内訳を見る"]');
    await page.locator('.sheet .seg button:has-text("内訳")').first().click();
    await page.waitForSelector('.sheet .wf .ln');
    await page.locator('.sheet .wf .ln:has-text("手取り収入")').first().click();
    await page.waitForTimeout(380);
    const sheet = page.locator('.sheet:not(.closing)').last();
    assert.equal(await sheet.locator('h2').textContent(), '収入');
    const inp = sheet.locator('.pane:not(.out) .field:has-text("手取り月収") input').first();
    const cur = Number(await inp.inputValue());
    await inp.fill(String(cur + 5));
    await inp.press('Enter');
    // シート下の予算プレビューが、その場で増えた額を表示する
    await page.waitForSelector('.sheet:not(.closing) .preview .diff.pos', { timeout: 15000 });
    // Esc は一番上のシートだけを閉じる
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    assert.equal(await page.locator('.sheet:not(.closing) h2').last().textContent(), '計算の内訳');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    await settle(page);
    assert.notEqual(await heroText(page), before, '収入を増やすと予算が変わる');
    await ctx.close();
  });

  it('月の収支: 項目をタップすると下に内訳が出て、内訳の行から入力を開ける（お小遣いを入れると内訳と予算に反映）', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    const before = await heroText(page);
    await page.click('nav button:nth-child(2)');
    await page.waitForSelector('.detail');
    for (const k of ['住宅費', '保険', '残額', '生活費']) {
      await page.click(`.legend button:has-text("${k}")`);
      await page.waitForTimeout(350);
      assert.equal(await page.locator(`.legend button[aria-selected="true"]:has-text("${k}")`).count(), 1);
      const head = await page.locator('.detail .label').first().textContent();
      assert.ok(head.includes(k === '残額' ? '残額の計算' : `${k}の内訳`), head);
      const r = await layoutReport(page);
      assert.deepEqual(r.clipped, [], `${k}: 中身が切れている部品`);
      assert.ok(r.docW <= r.iw);
    }
    // 生活費の内訳はまとまり（大人の生活費・お小遣い・子供ごと）で出て、合計は生活費と一致する
    const groupSum = await page.$$eval('.detail .ln .v', (els) => els.map((e) => e.textContent));
    assert.ok(groupSum.length >= 1, '生活費のまとまりが出る');
    // お小遣いのまとまり（ページ送り）→ 中の「◯◯のお小遣い」の行 → 入力を開く
    let row = page.locator('.detail button[aria-label="お小遣いの内訳を見る"]').first();
    for (let i = 0; i < 20 && !(await row.count()); i++) {
      await page.click('.detail .minipager button[aria-label="次のページ"]');
      await page.waitForTimeout(150);
    }
    await row.click();
    await page.waitForTimeout(300);
    assert.ok((await page.locator('.detail .label').first().textContent()).includes('お小遣い'), 'まとまりの中を開く');
    assert.deepEqual((await layoutReport(page)).clipped, [], 'まとまりの中: 中身が切れている部品');
    assert.equal(await page.locator('.detail .ln:has-text("自由費")').count(), 0, '自由費はお小遣いにまとめた');
    row = page.locator('.detail .ln:has-text("のお小遣い")').first();
    await row.click();
    await page.waitForTimeout(400);
    const sheet = page.locator('.sheet:not(.closing)').last();
    assert.equal(await sheet.locator('.seg button[aria-pressed="true"]').first().textContent(), 'お小遣い');
    assert.equal(await sheet.locator('.field:has-text("自由費")').count(), 0, '自由費の入力欄はない');
    const pocket = sheet.locator('.field:has-text("のお小遣い") input').first();
    await pocket.fill('9');
    await pocket.press('Enter');
    await page.waitForSelector('.sheet:not(.closing) .preview .diff.neg', { timeout: 15000 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.click('nav button:nth-child(1)');
    await settle(page);
    assert.notEqual(await heroText(page), before, 'お小遣いを増やすと予算が変わる');
    await ctx.close();
  });

  it('学資保険: 保険の画面から追加でき、子供の画面にも出る（スクロールなしで収まる）', async () => {
    const { ctx, page } = await open([375, 667]);
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("保険")');
    await page.waitForTimeout(350);
    await page.click('.sheet .btn:has-text("学資保険を追加")');
    await page.waitForTimeout(450);
    const sheet = page.locator('.sheet:not(.closing)').last();
    assert.match(await sheet.locator('h2').textContent(), /学資保険/);
    assert.match(await sheet.locator('.card.flat').textContent(), /返戻率 100%/);
    // 受取額を変えると返戻率が変わる
    const amt = sheet.locator('.field:has-text("受取額") input').first();
    await amt.fill('126');
    await amt.press('Enter');
    await page.waitForTimeout(300);
    assert.match(await sheet.locator('.card.flat').textContent(), /返戻率 105%/);
    assert.ok((await sheetOverflow(page)) <= 1, '学資保険の画面がはみ出さない');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
    await page.click('.tile:has-text("子供")');
    await page.waitForTimeout(350);
    await page.click('.sheet .item:has-text("第1子")');
    await page.waitForTimeout(350);
    await page.locator('.sheet:not(.closing)').last().locator('.seg button:has-text("学資")').click();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.sheet:not(.closing) .pane:not(.out) .item:has-text("学資保険")').count(), 1);
    assert.ok((await sheetOverflow(page)) <= 1);
    await ctx.close();
  });

  it('生活費（電気・水道・ガス・食費・携帯）・車のローン・旅行の逆算積立を入力でき、画面に収まる', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("生活費")');
    await page.waitForTimeout(400);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    const field = (label) => sheet().locator(`.field:has-text("${label}"):not(.pane.out .field)`).first();
    for (const k of ['食費', '電気代', '水道代', 'ガス代', '携帯代', 'その他の生活費']) assert.equal(await field(k).count(), 1, k);
    const before = await sheet().locator('.preview .value').textContent();
    const el = field('電気代').locator('input');
    await el.fill('1.5');
    await el.press('Enter');
    await page.waitForSelector('.sheet:not(.closing) .preview .diff', { timeout: 15000 });
    assert.notEqual(await sheet().locator('.preview .value').textContent(), before);
    assert.ok((await sheetOverflow(page)) <= 1, '生活費の画面');
    await sheet().locator('.seg button:has-text("車のローン")').click();
    await page.waitForTimeout(400);
    assert.equal(await field('自動車ローン').locator('input').inputValue(), '1.5', 'サンプルの車のローンが同じ欄に出る');
    assert.ok((await sheetOverflow(page)) <= 1, '車のローンの画面');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 旅行: 時期から逆算した毎月の積立
    await page.click('.tile:has-text("イベント")');
    await page.waitForTimeout(400);
    await sheet().locator('.btn:has-text("家族旅行")').click();
    await page.waitForTimeout(400);
    assert.match(await sheet().locator('.card.flat').textContent(), /あと\d+か月.*毎月/);
    assert.ok((await sheetOverflow(page)) <= 1, 'イベントの画面');
    await ctx.close();
  });

  it('育休・時短をボタンで設定でき、大きな出費のローン・子供の生活費の表が画面に収まる', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    // 育休・時短（かんたん設定）
    await page.click('.tile:has-text("育休・時短")');
    await page.waitForTimeout(400);
    const field = (label) => sheet().locator(`.field:has-text("${label}"):not(.pane.out .field)`).first();
    await field('産休＋育休').locator('.chip:has-text("1歳半")').click();
    await page.waitForTimeout(300);
    assert.equal(await field('産休＋育休').locator('.chip.on').textContent(), '1歳半');
    await field('時短勤務').locator('.chip:has-text("3歳まで")').click();
    await page.waitForTimeout(300);
    // カット率: 時短は給与の、育休は手取りの（空欄は法定の給付）
    const cutShort = sheet().locator('.field:has-text("時短の給与カット率") input').first();
    await cutShort.fill('40');
    await cutShort.press('Enter');
    const cutLeave = sheet().locator('.field:has-text("育休中の収入カット率") input').first();
    await cutLeave.fill('30');
    await cutLeave.press('Enter');
    await page.waitForTimeout(300);
    // 時短の期間を変えても、決めたカット率はそのまま
    await field('時短勤務').locator('.chip:has-text("小学校入学まで")').click();
    await page.waitForTimeout(300);
    assert.equal(await cutShort.inputValue(), '40');
    assert.ok((await sheetOverflow(page)) <= 1, '育休・時短のかんたん設定');
    // 見出しの期間 → 月単位の期間とカット率
    assert.match(await field('産休＋育休').locator('.linkbtn').textContent(), /^\d{4}\.\d{2}〜\d{4}\.\d{2}$/);
    await field('時短勤務').locator('.linkbtn').click();
    await page.waitForTimeout(400);
    assert.equal(await sheet().locator('h2').textContent(), '時短勤務');
    assert.equal(await sheet().locator('.field:has-text("給与のカット率") input').first().inputValue(), '40');
    assert.ok((await sheetOverflow(page)) <= 1, '時短勤務の設定');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await field('時短勤務').locator('.chip:has-text("3歳まで")').click();
    await page.waitForTimeout(300);
    await sheet().locator('.seg button:has-text("登録した予定")').click();
    await page.waitForTimeout(400);
    const list = await sheet().locator('.pane:not(.out)').last().textContent();
    assert.match(list, /時短勤務.*時短 40%カット/);
    assert.match(list, /1年7か月）・30%カット・産休含む/);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 車の買い替え → ローン
    await page.click('.tile:has-text("イベント")');
    await page.waitForTimeout(400);
    await sheet().locator('.item:has-text("車の買い替え")').click();
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("ローン")').click();
    await page.waitForTimeout(400);
    await sheet().locator('button[aria-label="この支出はローンを組む"]').click();
    await page.waitForTimeout(400);
    assert.match(await sheet().locator('.card.flat').textContent(), /毎月の返済（60回）/);
    assert.ok((await sheetOverflow(page)) <= 1, 'イベントのローン');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 子供の生活費（全国調査の表）
    await page.click('.tile:has-text("前提条件")');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("子供の生活費")').click();
    await page.waitForTimeout(400);
    assert.match(await sheet().textContent(), /小学生.*中学生.*高校生/);
    assert.ok((await sheetOverflow(page)) <= 1, '子供の生活費');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 共有（ホーム画面のアプリでは招待リンクで始める）
    await page.click('button[aria-label="データと設定"]');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("共有")').click();
    await page.waitForTimeout(400);
    assert.match(await sheet().textContent(), /このデータで共有を始める.*届いた招待リンクで参加する/);
    assert.ok((await sheetOverflow(page)) <= 1, '共有の画面');
    await ctx.close();
  });

  it('住む地域を選ぶと市の保育料・給食費で計算し、子供の画面に費用の根拠と出典が出る（画面に収まる）', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("前提条件")');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("住む地域")').click();
    await page.waitForTimeout(400);
    const before = await sheet().locator('.preview .value').textContent();
    await sheet().locator('.chip:has-text("豊田市")').click();
    await page.waitForSelector('.sheet:not(.closing) .preview .diff', { timeout: 15000 });
    assert.notEqual(await sheet().locator('.preview .value').textContent(), before, '地域で予算が変わる');
    const text = await sheet().textContent();
    assert.match(text, /D0\d階層/);
    assert.ok((await sheet().locator('.basis-row a:has-text("出典")').count()) >= 2, '出典のリンク');
    assert.match(await sheet().locator('.basis-row a').first().getAttribute('href'), /city\.toyota\.aichi\.jp/);
    assert.ok((await sheetOverflow(page)) <= 1, '住む地域の画面');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.click('.tile:has-text("子供")');
    await page.waitForTimeout(400);
    await sheet().locator('.item').first().click();
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("根拠")').click();
    await page.waitForTimeout(500);
    assert.match(await sheet().textContent(), /豊田市の.*階層/);
    assert.match(await sheet().textContent(), /小学校（公立）.*給食費は国の負担軽減で0円/);
    assert.ok((await sheetOverflow(page)) <= 1, '費用の根拠の画面');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    // 円グラフの真ん中はいつも「月の収入」
    await page.click('.screen .seg button:has-text("将来の家計")');
    await page.waitForTimeout(400);
    const center = await page.$eval('.donut-wrap svg', (e) => e.textContent);
    assert.match(center, /月の収入.*残り/);
    await ctx.close();
  });

  it('月の収支・年の収支: 夫婦それぞれの収入が出て、タップで収入の内訳 → その人の収入の入力を開ける', async () => {
    const { ctx, page } = await open([390, 844]);
    await settle(page);
    await page.click('nav button:nth-child(2)');
    await page.waitForSelector('.donut-col .incsplit');
    const who = await page.$$eval('.donut-col .incsplit .w', (els) => els.map((e) => e.textContent));
    assert.ok(who.some((t) => t.startsWith('たろう')) && who.some((t) => t.startsWith('はなこ')), who.join(' / '));
    await page.click('.donut-col');
    await page.waitForTimeout(350);
    assert.equal(await page.locator('.donut-col[aria-pressed="true"]').count(), 1);
    assert.match(await page.locator('.detail .label').first().textContent(), /収入の内訳/);
    assert.ok((await page.locator('.detail .ln .pdot').count()) > 0, '行に持ち主の色');
    // 配偶者の給与の行 → 配偶者の収入の画面
    let row = page.locator('.detail .ln:has-text("はなこの給与")').first();
    for (let i = 0; i < 10 && !(await row.count()); i++) {
      await page.click('.detail .minipager button[aria-label="次のページ"]');
      await page.waitForTimeout(150);
    }
    await row.click();
    await page.waitForTimeout(400);
    const sheet = page.locator('.sheet:not(.closing)').last();
    assert.equal(await sheet.locator('h2').textContent(), '収入');
    assert.match(await sheet.locator('.seg button[aria-pressed="true"]').first().textContent(), /^はなこ/);
    assert.match(await sheet.locator('.seg').first().textContent(), /たろう 月.*はなこ 月/, '切り替えに夫婦それぞれの手取り月収');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 年の収支: 年間の収入を持ち主別に（合計は収入と一致）
    await page.click('.screen .seg button:has-text("年の収支")');
    await page.waitForSelector('.incsplit.wide');
    const shares = await page.$$eval('.incsplit.wide .w small', (els) => els.map((e) => parseInt(e.textContent, 10)));
    assert.ok(Math.abs(shares.reduce((t, v) => t + v, 0) - 100) <= 2, shares.join(','));
    await ctx.close();
  });

  it('育休・時短: 追加しても同じ人の育休は2件にならず、重なったときは1件にまとめられる', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("育休・時短")');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("登録した予定")').click();
    await page.waitForTimeout(400);
    // 配偶者の育休はもうある → 追加はもう1人（たろう）の育休
    await sheet().locator('.btn:has-text("育休・産休")').click();
    await page.waitForTimeout(400);
    assert.equal(await sheet().locator('h2').textContent(), '育児休業');
    assert.equal(await sheet().locator('.seg button[aria-pressed="true"]').first().textContent(), 'たろう');
    // 「誰が」をはなこに変えると、はなこの育休と重なる → 1件にまとめる（2件にしない）
    await sheet().locator('.seg button:has-text("はなこ")').first().click();
    await page.waitForTimeout(400);
    await page.locator('text=1件にまとめました').first().waitFor();
    assert.equal(await sheet().locator('.dupbar').count(), 0);
    assert.ok((await sheetOverflow(page)) <= 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    const text = await sheet().locator('.pane:not(.out)').last().textContent();
    assert.equal((text.match(/はなこの育児休業/g) ?? []).length, 1, text);
    // たろうの育休を追加 → 2人とも育休がある状態で追加しても増えず、いまの予定を開く
    await sheet().locator('.btn:has-text("育休・産休")').click();
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await sheet().locator('.btn:has-text("育休・産休")').click();
    await page.waitForTimeout(400);
    assert.equal(await sheet().locator('h2').textContent(), '育児休業', 'いまの予定を開く');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    const list = await sheet().locator('.pane:not(.out)').last().textContent();
    assert.equal((list.match(/の育児休業/g) ?? []).length, 2, list.replace(/\s+/g, ' '));
    assert.equal(await sheet().locator('.dupbar').count(), 0);
    await ctx.close();
  });

  it('給与の推移: 夫婦それぞれの昇給率・昇給が止まる年齢を設定でき、グラフと時短・育休の時期が出る。月の収支に働き方のしるし', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    await page.click('nav button:nth-child(2)');
    await page.waitForSelector('.donut-col .wb');
    const marks = await page.$$eval('.donut-col .wb', (els) => els.map((e) => e.textContent));
    assert.ok(marks.every((t) => ['フル', '時短', '育休', '再雇用'].includes(t)) && marks.length === 2, marks.join(','));
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("収入")');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("給与の推移")').click();
    await page.waitForTimeout(400);
    assert.equal(await sheet().locator('.chart polyline').count(), 2, '夫婦2本の線');
    assert.ok((await sheet().locator('.chart rect').count()) >= 2, '時短・育休の時期の帯');
    const before = await sheet().locator('.wage-sum').textContent();
    const age = sheet().locator('.field:has-text("何歳まで昇給") input').first();
    await age.fill('45');
    await age.press('Enter');
    const after = sheet().locator('.field:has-text("その後") input').first();
    await after.fill('-1');
    await after.press('Enter');
    await page.waitForTimeout(400);
    const now = await sheet().locator('.wage-sum').textContent();
    assert.notEqual(now, before);
    assert.match(now, /（45歳）/, '最高は昇給が止まる年齢');
    assert.ok((await sheetOverflow(page)) <= 1, '給与の推移');
    // 配偶者に切り替えると、配偶者の設定（本人の設定は残る）
    await sheet().locator('.seg button:has-text("はなこ")').click();
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("給与の推移")').click();
    await page.waitForTimeout(400);
    assert.equal(await sheet().locator('.field:has-text("何歳まで昇給") input').first().inputValue(), '');
    assert.match(await sheet().locator('.wage-sum').textContent(), /^はなこ/);
    await ctx.close();
  });

  it('375×560: 円グラフを隠す高さでも、夫婦の収入は凡例の空き枠に重ならずに出る', async () => {
    const { ctx, page } = await open([375, 560]);
    await page.click('nav button:nth-child(2)');
    await page.waitForSelector('.donut-col');
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => {
      const box = document.querySelector('.donut-col').getBoundingClientRect();
      const hit = [...document.querySelectorAll('.legend button.li')].filter((b) => {
        const q = b.getBoundingClientRect();
        return q.right > box.left + 0.5 && q.left < box.right - 0.5 && q.bottom > box.top + 0.5 && q.top < box.bottom - 0.5;
      });
      return { h: box.height, w: box.width, hit: hit.length, amounts: document.querySelectorAll('.donut-col .w:not(.k-other) b').length };
    });
    assert.ok(r.h > 10 && r.w > 100, JSON.stringify(r));
    assert.equal(r.hit, 0, '凡例の項目と重ならない');
    assert.equal(r.amounts, 2);
    await ctx.close();
  });

  it('ローンをボーナス払い（割合・金額）で試算でき、画面に収まる', async () => {
    for (const size of [[375, 667], [375, 560]]) {
      const { ctx, page } = await open(size);
      await settle(page);
      const sheet = () => page.locator('.sheet:not(.closing)').last();
      await page.click('nav button:nth-child(4)');
      await page.click('.screen .btn:has-text("条件")');
      await page.waitForTimeout(400);
      await sheet().locator('.seg button:has-text("ボーナス")').first().click();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('#bonus-compare').count(), 0, 'なしのときは比べを出さない');
      await sheet().locator('.seg button:has-text("割合で")').click();
      await page.waitForSelector('#bonus-compare:has-text("毎月の返済")', { timeout: 15000 });
      assert.ok((await sheetOverflow(page)) <= 1, `割合で ${size}`);
      await sheet().locator('.seg button:has-text("金額で")').click();
      await page.waitForTimeout(300);
      assert.equal(await sheet().locator('.field:has-text("ボーナス月に足す額")').count(), 1);
      await sheet().locator('.seg button:has-text("7・12月")').click();
      await page.waitForTimeout(300);
      assert.ok((await sheetOverflow(page)) <= 1, `金額で ${size}`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      assert.ok((await page.locator('.screen').textContent()).includes('ボーナス併用'), 'ローン画面の条件に出る');
      await page.waitForSelector('.kpi:has-text("賞与月 +")', { timeout: 15000 });
      await ctx.close();
    }
  });

  it('繰上返済・収入の変化・売却を入力でき、画面に収まる', async () => {
    const { ctx, page } = await open([375, 667]);
    await settle(page);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    // 繰上返済（ローンの条件）
    await page.click('nav button:nth-child(4)');
    await page.click('.screen .btn:has-text("条件")');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("繰上返済")').click();
    await page.waitForTimeout(400);
    await sheet().locator('.btn:has-text("繰上返済を追加")').click();
    await page.waitForTimeout(400);
    assert.equal(await sheet().locator('h2').textContent(), '繰上返済');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.waitForSelector('.sheet:not(.closing) .card.flat:has-text("減る利息")', { timeout: 15000 });
    assert.ok((await sheetOverflow(page)) <= 1, '繰上返済の画面');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 収入の変化
    await page.click('nav button:nth-child(2)');
    await page.click('text=ライフプランを入力');
    await page.click('.tile:has-text("収入")');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("収入の変化")').click();
    await page.waitForTimeout(400);
    await sheet().locator('button[aria-label="定年後に再雇用で働く"]').click();
    await page.waitForTimeout(300);
    assert.equal(await sheet().locator('.field:has-text("再雇用の手取り月収")').count(), 1);
    assert.ok((await sheetOverflow(page)) <= 1, '収入の変化の画面');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 売却
    await page.click('.screen .seg button:has-text("将来の家計")');
    await page.waitForTimeout(300);
    await page.click('.screen .chip:has-text("前提")');
    await page.waitForTimeout(400);
    await sheet().locator('.item:has-text("売却・住み替え")').click();
    await page.waitForTimeout(400);
    await sheet().locator('button[aria-label="家を売却する予定がある"]').click();
    await page.waitForTimeout(400);
    assert.ok((await sheetOverflow(page)) <= 1, '売却の画面');
    await ctx.close();
  });

  it('タブを素早く連打しても、最後に選んだ画面1枚だけが残る', async () => {
    const { ctx, page } = await open([390, 844]);
    for (const i of [2, 3, 4, 5, 1, 4, 2, 3]) await page.click(`nav button:nth-child(${i})`, { delay: 0 });
    await page.waitForTimeout(600);
    const panes = await page.$$eval('.main > .switcher > .pane', (els) => els.map((e) => e.dataset.pane));
    assert.deepEqual(panes, ['in']);
    assert.equal(await page.locator('nav button[aria-current="page"]').count(), 1);
    assert.equal(await page.locator('nav button:nth-child(3)').getAttribute('aria-current'), 'page');
    await ctx.close();
  });

  it('「視差効果を減らす」設定では横移動なしのフェードになる', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await page.goto(srv.url);
    await page.waitForSelector('.hero .amount', { timeout: 20000 });
    await page.click('nav button:nth-child(2)');
    const tf = await page.$eval('.main .pane', (e) => getComputedStyle(e).transform);
    assert.ok(tf === 'none' || /matrix\(1, 0, 0, 1, 0, 0\)/.test(tf), `transform: ${tf}`);
    await ctx.close();
  });
});

describe('家計のゆとり（年ごとの緑・黄・赤）', () => {
  for (const size of [[390, 844], [375, 560]]) {
    it(`${size.join('×')}: 年ごとの帯が出て、タップでその年の詳しい内容 → 前後の年に切り替えられる`, async () => {
      const { ctx, page } = await open(size);
      await settle(page);
      await page.click('nav button:nth-child(2)');
      await page.waitForSelector('.hstrip svg rect[data-level]');
      const levels = await page.$$eval('.hstrip rect[data-level]', (els) => els.map((e) => e.dataset.level));
      assert.ok(levels.length > 30, `年の数 ${levels.length}`);
      assert.ok(levels.every((l) => ['ok', 'warn', 'tight'].includes(l)));
      // 年の横に、その年の判定
      assert.match(await page.locator('.yearbar .hl-chip').textContent(), /ゆとり|きつくなり始め|きつい/);
      // 帯の右寄り（老後）をタップ → その年を選び、詳しい内容のシートを開く
      const before = parseInt(await page.locator('.yearbar .y b').textContent(), 10);
      const box = await page.locator('.hstrip svg').boundingBox();
      await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
      await page.waitForTimeout(450);
      const sheet = page.locator('.sheet:not(.closing)').last();
      const title = await sheet.locator('h2').textContent();
      const m = title.match(/^(\d{4})年の家計のゆとり$/);
      assert.ok(m, title);
      const y = Number(m[1]);
      assert.ok(y > before + 20, `右寄りの年 ${y}`);
      assert.ok((await sheet.locator('.hl-r').count()) > 0, '判定の理由');
      assert.match(await sheet.locator('.hl-hero').textContent(), /ゆとり|きつくなり始め|きつい/);
      assert.ok((await sheetOverflow(page)) <= 1, 'シートがはみ出さない');
      // 前の年へ
      await sheet.locator('button[aria-label="前の年"]').click();
      await page.waitForTimeout(250);
      assert.equal(await sheet.locator('h2').textContent(), `${y - 1}年の家計のゆとり`);
      assert.ok((await sheetOverflow(page)) <= 1);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      // 閉じると、画面の年もその年になっている
      assert.equal(await page.locator('.yearbar .y b').textContent(), `${y - 1}年`);
      // 年の横の判定をタップしても開く
      await page.click('.yearbar .hl-chip');
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.sheet:not(.closing) h2').last().textContent(), `${y - 1}年の家計のゆとり`);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
});

describe('家計のゆとりのシートの高さ', () => {
  for (const size of [[390, 844], [375, 560]]) {
    it(`${size.join('×')}: 年を続けて送っても ‹ › と「内訳を見る」の位置が動かない`, async () => {
      const { ctx, page } = await open(size);
      await settle(page);
      await page.click('nav button:nth-child(2)');
      await page.waitForSelector('.hstrip svg rect[data-level]');
      const box = await page.locator('.hstrip svg').boundingBox();
      await page.mouse.click(box.x + 2, box.y + 6);
      await page.waitForTimeout(450);
      const sheet = page.locator('.sheet:not(.closing)').last();
      const next = sheet.locator('button[aria-label="次の年"]');
      const pos = async () => [(await next.boundingBox()).y, (await sheet.locator('.hl-actions .btn.primary').boundingBox()).y];
      const first = await pos();
      // 判定や前年からの変化・できごとの数が違う年をまたいで送る（購入・出産・入学・退職のあたりも通る）
      for (let k = 0; k < 40; k++) {
        await next.click();
        await page.waitForTimeout(60);
        const p = await pos();
        assert.ok(Math.abs(p[0] - first[0]) < 0.5, `${k}: ‹ › が動いた ${first[0]} → ${p[0]}`);
        assert.ok(Math.abs(p[1] - first[1]) < 0.5, `${k}: 内訳を見るが動いた ${first[1]} → ${p[1]}`);
        if (k % 8 === 0) assert.ok((await sheetOverflow(page)) <= 1, `${k}: はみ出さない`);
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
});

describe('家計のゆとりの内訳', () => {
  for (const size of [[390, 844], [375, 560]]) {
    it(`${size.join('×')}: 年の詳しい内容 → 内訳を見る で、全項目・前年からの変化・予備資金の説明が出る`, async () => {
      const { ctx, page } = await open(size);
      await settle(page);
      await page.click('nav button:nth-child(2)');
      await page.waitForSelector('.hstrip svg rect[data-level]');
      const box = await page.locator('.hstrip svg').boundingBox();
      await page.mouse.click(box.x + box.width * 0.1, box.y + 6);
      await page.waitForTimeout(450);
      assert.match(await page.locator('.sheet:not(.closing) .hl-prev').last().textContent(), /前年（\d{4}年）は.*余り（月平均）は/);
      await page.click('.sheet:not(.closing) .hl-actions .btn.primary');
      await page.waitForTimeout(450);
      const sheet = page.locator('.sheet:not(.closing)').last();
      const title = await sheet.locator('h2').textContent();
      assert.match(title, /^\d{4}年の内訳$/);
      assert.ok((await sheetOverflow(page)) <= 1, 'シートがはみ出さない（項目は中で縦に動かす）');
      const heads = await sheet.locator('.yb-sec h3').allTextContents();
      for (const h of ['前年', '収入', '生活費', '住宅費', '現金と予備資金', '判定のものさし']) assert.ok(heads.some((x) => x.startsWith(h)), `${h} がある: ${heads.join('|')}`);
      assert.match(await sheet.locator('.yb-note').first().textContent(), /予備資金.*毎月かかる支出.*か月/);
      // 月平均 → 年の合計
      const m = await sheet.locator('.yb-eq .sum b').textContent();
      await sheet.locator('.yb-unit button:has-text("年の合計")').click();
      await page.waitForTimeout(150);
      assert.notEqual(await sheet.locator('.yb-eq .sum b').textContent(), m);
      // 前の年へ
      await sheet.locator('button[aria-label="前の年"]').click();
      await page.waitForTimeout(200);
      assert.equal(await sheet.locator('h2').textContent(), `${Number(title.slice(0, 4)) - 1}年の内訳`);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
});

describe('買う前のチェックリスト', () => {
  for (const size of [[390, 844], [375, 560]]) {
    it(`${size.join('×')}: ホームから開き、家計の自動判定・チェック・項目の追加ができ、再読み込み後も残る`, async () => {
      const { ctx, page } = await open(size);
      await settle(page);
      assert.match(await page.locator('.ck-quick').textContent(), /買う前チェック\s*\d+\/\d+/);
      await page.click('.ck-quick');
      await page.waitForTimeout(450);
      const sheet = page.locator('.sheet:not(.closing)').last();
      assert.equal(await sheet.locator('h2').textContent(), '買う前のチェックリスト');
      // 家計: 家賃とローンが重なる時期を自動で判定
      const auto = await sheet.locator('.pane:not(.out) .ck-auto').allTextContents();
      assert.ok(auto.some((t) => t.includes('家賃とローンが重なる時期')), auto.join('|'));
      assert.ok(auto.some((t) => t.includes('家計がきつくなる年がない')));
      assert.ok((await sheetOverflow(page)) <= 1, '家計のページがはみ出さない');
      const total = Number((await sheet.locator('.ck-sum').textContent()).match(/\/\s*(\d+)/)[1]);
      const done0 = Number(await sheet.locator('.ck-sum b').textContent());
      // 価格: AIで値段を比較した にチェック
      for (const t of ['価格', '費用', '物件', '契約']) {
        await sheet.locator(`.ck-tabs button:has-text("${t}")`).click();
        await page.waitForTimeout(400);
        assert.ok((await sheetOverflow(page)) <= 1, `${t}のページがはみ出さない`);
      }
      await sheet.locator('.ck-tabs button:has-text("価格")').click();
      await page.waitForTimeout(400);
      const ai = sheet.locator('.pane:not(.out) .ck-hit', { hasText: 'AIで値段を比較した' });
      await ai.click();
      await page.waitForTimeout(150);
      assert.equal(await ai.getAttribute('aria-checked'), 'true');
      assert.equal(Number(await sheet.locator('.ck-sum b').textContent()), done0 + 1);
      // 追加: 自分の項目
      await sheet.locator('.ck-tabs button:has-text("追加")').click();
      await page.waitForTimeout(400);
      await sheet.locator('.ck-add input').fill('駐車場の幅を測った');
      await sheet.locator('.ck-add button[type="submit"]').click();
      await page.waitForTimeout(200);
      assert.equal(await sheet.locator('.pane:not(.out) .ck-row .t').last().textContent(), '駐車場の幅を測った');
      assert.match(await sheet.locator('.ck-sum').textContent(), new RegExp(`/\\s*${total + 1}`));
      // 再読み込みしても残る
      await page.waitForTimeout(2500);
      await page.reload();
      await settle(page);
      assert.match(await page.locator('.ck-quick').textContent(), new RegExp(`${done0 + 1}/${total + 1}`));
      // 家計の項目をタップすると関係する入力を開く
      await page.click('.ck-quick');
      await page.waitForTimeout(450);
      await page.locator('.sheet:not(.closing) .ck-auto', { hasText: '家賃とローンが重なる時期' }).click();
      await page.waitForTimeout(450);
      assert.ok((await page.locator('.sheet:not(.closing)').count()) >= 2, '入力のシートが上に開く');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
});

describe('夫婦で共有（claude.ai の保存領域を模したもの）', () => {
  // claude.ai の db・user を、ブラウザ内のメモリで置き換える。__push で「相手の更新」を起こす
  const stub = () => {
    const docs = {};
    const subs = {};
    const snap = (path) => ({ id: path.split('/').pop(), exists: !!docs[path], data: () => (docs[path] ? { ...docs[path] } : undefined), metadata: { fromCache: false, hasPendingWrites: false } });
    const fire = (path) => (subs[path] ?? []).forEach((fn) => fn(snap(path)));
    const db = {
      doc: (path) => ({
        get: async () => snap(path),
        set: async (body) => { docs[path] = body; setTimeout(() => fire(path), 0); },
        onSnapshot: (next) => { (subs[path] ??= []).push(next); setTimeout(() => next(snap(path)), 0); return () => { subs[path] = subs[path].filter((f) => f !== next); }; },
      }),
    };
    const user = { id: async () => 'me', profiles: async (ids) => Object.fromEntries([].concat(ids).map((i) => [i, { id: i, name: i === 'wife' ? 'はなこ' : '' }])) };
    window.__docs = docs;
    window.__push = (path, body) => { docs[path] = body; fire(path); };
    window.claude = { use: async (n) => (n === 'db' ? db : n === 'user' ? user : null) };
  };

  it('共有を始めると共有の場所に保存され、相手が更新すると取り込んで知らせる（知らせない設定も選べる）', async () => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.addInitScript(stub);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(srv.url);
    await page.waitForSelector('.hero .amount', { timeout: 20000 });
    await settle(page);
    const sheet = () => page.locator('.sheet:not(.closing)').last();
    await page.click('button[aria-label="データと設定"]');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("共有")').click();
    await page.waitForTimeout(400);
    await sheet().locator('.btn:has-text("このデータで共有を始める")').click();
    await page.waitForFunction(() => window.__docs['shared/household']?.updatedBy === 'me', null, { timeout: 5000 });
    await page.waitForSelector('.sheet:not(.closing) .chip:has-text("共有中")');
    assert.ok((await sheetOverflow(page)) <= 1, '共有の画面');
    assert.equal(await sheet().locator('button[aria-label="相手が更新したら知らせる"]').getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // 相手（はなこさん）が収入を変えた
    const before = await heroText(page);
    const partner = (net) => page.evaluate((net) => {
      const cur = window.__docs['shared/household'];
      const d = JSON.parse(cur.payload);
      d.plan.self.netMonthly = net;
      d.updatedAt = Date.now() + 1000;
      window.__push('shared/household', { ...cur, payload: JSON.stringify(d), updatedAt: d.updatedAt, updatedBy: 'wife' });
    }, net);
    await partner(500_000);
    await page.waitForSelector('.toast:has-text("はなこさんが更新しました")', { timeout: 5000 });
    await settle(page);
    assert.notEqual(await heroText(page), before, '相手の更新が反映される');
    // 取り込んだ更新は、共有の場所へ自分の名前で書き戻さない
    await page.waitForTimeout(2200);
    assert.equal(await page.evaluate(() => window.__docs['shared/household'].updatedBy), 'wife');
    // 知らせない設定
    await page.click('button[aria-label="データと設定"]');
    await page.waitForTimeout(400);
    await sheet().locator('.seg button:has-text("共有")').click();
    await page.waitForTimeout(400);
    assert.match(await sheet().textContent(), /はなこさん/);
    await sheet().locator('button[aria-label="相手が更新したら知らせる"]').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(3000);
    const mid = await heroText(page);
    await partner(250_000);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.toast:has-text("更新しました")').count(), 0, '知らせない設定ではトーストを出さない');
    await settle(page);
    assert.notEqual(await heroText(page), mid, '知らせなくてもデータはそろう');
    await ctx.close();
  });
});

describe('招待リンクで夫婦の端末をつなぐ（ホーム画面のアプリ）', () => {
  // 同期サービス（暗号化ルーム）と同じ動きをする偽サーバー。2台の端末（別々のブラウザ）から使う
  const API = 'https://tabi-planner-sync.prettybell7.chatgpt.site/api/rooms/';
  const rooms = new Map();
  const handler = async (route) => {
    const req = route.request();
    const id = req.url().slice(API.length);
    const h = req.headers();
    const room = rooms.get(id);
    const res = (status, body, rev) => route.fulfill({ status, body, headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'X-Tabi-Revision', ...(rev ? { 'X-Tabi-Revision': String(rev) } : {}) } });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT' } });
    if (req.method() === 'POST') {
      rooms.set(id, { auth: h.authorization, body: req.postDataBuffer(), rev: 1 });
      return res(201, '', 1);
    }
    if (!room) return res(404, '');
    if (room.auth !== h.authorization) return res(403, '');
    if (req.method() === 'GET') return h['if-none-match'] === `"${room.rev}"` ? res(304, '', room.rev) : res(200, room.body, room.rev);
    if (Number(h['x-tabi-revision']) !== room.rev) return res(409, '', room.rev);
    room.body = req.postDataBuffer();
    room.rev++;
    return res(200, '', room.rev);
  };
  const device = async () => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route(`${API}**`, handler);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    return { ctx, page, sheet: () => page.locator('.sheet:not(.closing)').last() };
  };

  it('共有を始めて招待リンクを送り、相手がリンクから参加すると、相手の更新が届いて知らせる', async () => {
    // 夫: 共有を始める
    const A = await device();
    await A.page.goto(srv.url);
    await A.page.waitForSelector('.hero .amount', { timeout: 20000 });
    await settle(A.page);
    await A.page.click('button[aria-label="データと設定"]');
    await A.page.waitForTimeout(400);
    await A.sheet().locator('.seg button:has-text("共有")').click();
    await A.page.waitForTimeout(400);
    const nameA = A.sheet().locator('.field:has-text("呼び名") input');
    await nameA.fill('しょうた');
    await nameA.press('Enter');
    await A.sheet().locator('.btn:has-text("このデータで共有を始める")').click();
    await A.page.waitForSelector('.sheet:not(.closing) .chip:has-text("共有中")', { timeout: 5000 });
    const href = await A.sheet().locator('a:has-text("LINEで招待")').getAttribute('href');
    assert.match(href, /^https:\/\/line\.me\/R\/share\?text=/);
    const text = decodeURIComponent(href.split('text=')[1]);
    assert.match(text, /しょうたから/);
    const link = text.match(/https?:\S+#join=\S+/)[0];
    assert.ok((await sheetOverflow(A.page)) <= 1, '共有の画面（共有中）');
    await A.page.keyboard.press('Escape');
    await A.page.waitForTimeout(400);
    assert.equal(rooms.size, 1);
    assert.ok(!rooms.values().next().value.body.toString('latin1').includes('plan'), 'サーバーには暗号化したデータだけ');

    // 妻: 届いたリンクを開いて参加する（自分の端末は空のデータ）
    const B = await device();
    await B.page.goto(link.replace(/^https?:\/\/[^/]+\/?/, srv.url.replace(/\/?$/, '/')));
    await B.page.waitForSelector('.sheet:not(.closing) h2:has-text("共有の招待")', { timeout: 20000 });
    await B.page.waitForSelector('.sheet:not(.closing) .bubble:has-text("しょうたさんの家計に参加する")', { timeout: 5000 });
    assert.ok((await sheetOverflow(B.page)) <= 1, '招待の画面');
    const nameB = B.sheet().locator('.field:has-text("呼び名") input');
    await nameB.fill('しほ');
    await nameB.press('Enter');
    await B.sheet().locator('.btn:has-text("参加する")').click();
    await B.page.waitForSelector('.toast:has-text("しょうたさんの共有データに参加しました")', { timeout: 5000 });
    await B.page.waitForSelector('.hero .amount', { timeout: 20000 });
    await settle(B.page);
    assert.equal(await heroText(B.page), await heroText(A.page), '同じデータになる');

    // 妻がメモを追加 → 夫に届いて知らせる
    await B.page.click('nav button:nth-child(5)');
    await B.page.click('.btn.primary:has-text("メモ")');
    await B.page.fill('#memo-title', '妻のメモ');
    await B.page.click('.sheet-foot .btn.primary');
    await A.page.waitForSelector('.toast:has-text("しほさんが更新しました")', { timeout: 12000 });
    await A.page.click('nav button:nth-child(5)');
    await A.page.waitForSelector('.memo:has-text("妻のメモ")', { timeout: 3000 });

    // 夫の変更も妻に届く（逆向き）
    await A.page.click('.btn.primary:has-text("メモ")');
    await A.page.fill('#memo-title', '夫のメモ');
    await A.page.click('.sheet-foot .btn.primary');
    await B.page.waitForSelector('.toast:has-text("しょうたさんが更新しました")', { timeout: 12000 });
    await B.page.waitForSelector('.memo:has-text("夫のメモ")', { timeout: 3000 });
    assert.equal(await B.page.locator('.memo:has-text("妻のメモ")').count(), 1, '妻のメモも残る');

    // 再読み込みしても共有はつながったまま
    await A.page.reload();
    await A.page.waitForSelector('.memo:has-text("妻のメモ")', { timeout: 20000 });
    await A.page.click('button[aria-label="データと設定"]');
    await A.page.waitForTimeout(400);
    await A.sheet().locator('.seg button:has-text("共有")').click();
    await A.page.waitForSelector('.sheet:not(.closing) .chip:has-text("共有中")', { timeout: 5000 });
    await A.ctx.close();
    await B.ctx.close();
  });
});

describe('新しい版のお知らせ（ホーム画面のアプリ）', () => {
  it('公開されている版が違うと「新しい版があります」を出し、同じなら出さない。設定に版を表示する', async () => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route(/version\.json/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ build: 'zzzzzzzz' }) }));
    const page = await ctx.newPage();
    await page.goto(srv.url);
    await page.waitForSelector('.toast.update:has-text("新しい版があります")', { timeout: 20000 });
    await ctx.close();
    const same = await open();
    await same.page.waitForTimeout(1500);
    assert.equal(await same.page.locator('.toast.update').count(), 0);
    await same.page.click('button[aria-label="データと設定"]');
    await same.page.waitForTimeout(400);
    await same.page.locator('.sheet:not(.closing) .seg button:has-text("アプリ")').click();
    await same.page.waitForTimeout(300);
    assert.match(await same.page.locator('.sheet:not(.closing)').textContent(), /版 [0-9a-f]{8}/);
    assert.ok((await sheetOverflow(same.page)) <= 1, 'このアプリの画面');
    await same.ctx.close();
  });
});

describe('エラー', () => {
  it('ブラウザのエラーが出ていない', () => {
    assert.deepEqual(errors, []);
  });
});
