import { expect, test, type Page } from '@playwright/test';
import { launch, type Harness } from './harness';

let h: Harness;
let page: Page;

test.beforeAll(async () => {
  h = await launch();
});

test.afterAll(async () => {
  await h?.close();
});

test.beforeEach(async () => {
  await h.clearStorage();
  page = await h.context.newPage();
  await page.goto(`${h.base}/gemini`);
  await expect(page.locator('#streamed-item')).toHaveAttribute('data-khatt', /\d+/);
});

test.afterEach(async () => {
  await page.close();
});

const direction = (selector: string) =>
  page.locator(selector).evaluate((el) => getComputedStyle(el).direction);
const mark = (selector: string) => page.locator(selector).getAttribute('data-khatt-dir');
/** Gaps between the element's text and its left and right edges. */
const gaps = (selector: string) =>
  page.locator(selector).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { left: Math.round(text.left - box.left), right: Math.round(box.right - text.right) };
  });

test('a list guessed left-to-right from its first English title is made right-to-left', async () => {
  await expect(page.locator('#ol-streamed')).toHaveAttribute('data-khatt-dir', 'rtl');
  expect(await direction('#ol-streamed')).toBe('rtl');
  // Its numbers sit on the right, next to the items.
  const { marker, box } = await page.locator('#ol-streamed > li').first().evaluate((li) => ({
    marker: li.getBoundingClientRect().right,
    box: li.parentElement!.getBoundingClientRect().right,
  }));
  expect(box - marker).toBeGreaterThan(10);
});

test('lines mixing Arabic with English names, guessed left-to-right, are made right-to-left', async () => {
  for (const id of ['#title-mixed', '#title-arabic-first', '#h-compare', '#prices']) {
    await expect(page.locator(id)).toHaveAttribute('data-khatt-dir', 'rtl');
    expect(await direction(id)).toBe('rtl');
  }
});

test('keeps the guesses that are right: English lines, and a number laid out left-to-right', async () => {
  // No Arabic at all: never touched.
  expect(await mark('#title-latin')).toBeNull();
  expect(await direction('#title-latin')).toBe('ltr');
  // English with one Arabic word.
  await expect(page.locator('#english')).toHaveAttribute('data-khatt', /\d+/);
  expect(await mark('#english')).toBeNull();
  expect(await direction('#english')).toBe('ltr');
  // A phone number beside an Arabic label: no Latin words to have guessed from.
  await expect(page.locator('#stamped-phone')).toHaveAttribute('data-khatt', /\d+/);
  expect(await mark('#stamped-phone')).toBeNull();
  expect(await direction('#stamped-phone')).toBe('ltr');
});

test('English-only titles in a right-to-left list sit next to their number, still left-to-right', async () => {
  await expect(page.locator('#ol-reload')).toHaveAttribute('data-khatt-align', '');
  await expect(page.locator('#ol-streamed')).toHaveAttribute('data-khatt-align', '');
  for (const id of ['#title-latin', '#streamed-title']) {
    // Left-to-right, so the colon stays at the end; aligned to the right, by the number.
    expect(await direction(id)).toBe('ltr');
    const { left, right } = await gaps(id);
    expect(right).toBeLessThan(2);
    expect(left).toBeGreaterThan(100);
  }
});

test('respects a site’s own dir="ltr" lines when it does not label every block', async () => {
  for (const id of ['#contact-phone', '#contact-mixed']) {
    await expect(page.locator(id)).toHaveAttribute('data-khatt', /\d+/);
    expect(await mark(id)).toBeNull();
    expect(await direction(id)).toBe('ltr');
  }
  // An English item in such a list keeps its place on the left.
  expect(await page.locator('#contact-list').getAttribute('data-khatt-align')).toBeNull();
  expect((await gaps('#contact-en')).left).toBeLessThan(2);
});

test('respects dir="ltr" on a line of a right-to-left page', async () => {
  await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
    const p = document.createElement('p');
    p.id = 'page-ltr';
    p.dir = 'ltr';
    p.textContent = 'Claude غيّر طريقة العمل كلها وصار الشغل ممتعا جدا.';
    document.body.append(p);
  });
  await expect(page.locator('#page-ltr')).toHaveAttribute('data-khatt', /\d+/);
  expect(await mark('#page-ltr')).toBeNull();
  expect(await direction('#page-ltr')).toBe('ltr');
});

/**
 * Streams an answer in as Gemini does: each block is labelled when it is first shown and
 * keeps the label; its text then grows by swapping the spans inside it for longer ones.
 */
const streamAnswer = () =>
  page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 60));
    const add = (parent: Element, html: string) => {
      const t = document.createElement('template');
      t.innerHTML = html;
      const el = t.content.firstElementChild!;
      parent.append(el);
      return el;
    };
    const grow = async (block: Element, tag: string, steps: string[]) => {
      for (const text of steps) {
        await tick();
        const part = document.createElement(tag);
        part.textContent = text;
        block.replaceChildren(part);
      }
    };

    const panel = add(document.body, '<div id="live" class="markdown" dir="rtl"></div>');
    add(panel, '<p dir="rtl"><span>لو بتجمع جهاز جديد وعايز أداء مستقر، دي أنسب الاختيارات.</span></p>');
    const ol = add(panel, '<ol id="live-ol" dir="ltr"><li><p dir="ltr"><b>G.Skill Trident Z5 Neo RGB:</b></p></li></ol>');
    const ul = add(ol.firstElementChild!, '<ul dir="rtl"><li><p id="live-item" dir="rtl"><span>ن</span></p></li></ul>');
    await grow(ul.querySelector('p')!, 'span', [
      'نسخة 32',
      'نسخة 32 جيجا لون أسود',
      'نسخة 32 جيجا لون أسود، وهي أنسب نسخة للألعاب والشغل اليومي على البوردة دي.',
    ]);
    const li = add(ol, '<li><p id="live-title" dir="ltr"><b>ا</b></p></li>');
    await grow(li.querySelector('p')!, 'b', [
      'البديل',
      'البديل المضمون (Corsair',
      'البديل المضمون (Corsair Vengeance RGB 6000MHz CL28 EXPO):',
    ]);
    add(li, '<ul dir="rtl"><li><p dir="rtl"><span>فيه تجارب فعلية مؤكدة لمستخدمين مشغلين الكيت ده من غير مشاكل.</span></p></li></ul>');
  });

test('fixes the guesses while an answer streams in, as Gemini builds it', async () => {
  await streamAnswer();
  await expect(page.locator('#live-ol')).toHaveAttribute('data-khatt-dir', 'rtl');
  await expect(page.locator('#live-title')).toHaveAttribute('data-khatt-dir', 'rtl');
  expect(await direction('#live-ol')).toBe('rtl');
  expect(await direction('#live-title')).toBe('rtl');
});

test('a list stays right-to-left in every frame while the text that flipped it is swapped', async () => {
  await streamAnswer();
  await expect(page.locator('#live-ol')).toHaveAttribute('data-khatt-dir', 'rtl');
  // Gemini swaps spans inside an animation frame. The direction is read right after that
  // frame, before the next one, where Khatt does its work.
  const seen = await page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const out: string[] = [];
        const item = document.getElementById('live-item')!;
        const list = document.getElementById('live-ol')!;
        const step = () =>
          requestAnimationFrame(() => {
            const span = document.createElement('span');
            span.textContent = `نسخة 32 جيجا لون أسود، وهي أنسب نسخة للألعاب ${out.length}`;
            item.replaceChildren(span);
            setTimeout(() => {
              out.push(getComputedStyle(list).direction);
              if (out.length < 5) step();
              else resolve(out);
            }, 0);
          });
        step();
      }),
  );
  expect(seen).toEqual(['rtl', 'rtl', 'rtl', 'rtl', 'rtl']);
});

test('switching direction fixing off restores the page’s own guesses', async () => {
  await expect(page.locator('#ol-streamed')).toHaveAttribute('data-khatt-dir', 'rtl');
  await h.setStorage({ global: { fixDirection: false } });
  await expect(page.locator('[data-khatt-dir]')).toHaveCount(0);
  await expect(page.locator('[data-khatt-align]')).toHaveCount(0);
  expect(await direction('#ol-streamed')).toBe('ltr');
  expect(await direction('#title-mixed')).toBe('ltr');
  expect((await gaps('#title-latin')).left).toBeLessThan(2);
});
