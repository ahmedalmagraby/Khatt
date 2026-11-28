import { arabicShare, startsWithArabic } from '@/lib/arabic';
import { ALIGN_ATTR, DIR_ATTR } from '@/lib/css';

/**
 * - `rtl`      the block is right-to-left as a whole, and aligned to the right
 * - `rtl-bidi` right-to-left as a whole, alignment left as the site set it
 * - `auto`     each paragraph in the block takes its direction from its own first letter
 * - `bidi`     as `auto`, alignment left as the site set it
 */
export type DirectionValue = 'rtl' | 'rtl-bidi' | 'auto' | 'bidi';

export interface DirectionFix {
  target: Element;
  value: DirectionValue;
  /** An inline `dir="auto"` wrapper between the text and `target` that needs the same direction. */
  also?: Element;
}

// localName, not tagName: tagName is only upper-cased for HTML elements in HTML documents.
const LIST_NAMES = new Set(['ul', 'ol', 'menu']);
/** Input types whose direction should follow what is typed. */
const DIR_FIELD_TYPES = new Set(['text', 'search']);
/** Input types that draw text (a value, a label or a placeholder) and so need the font. */
const FONT_FIELD_TYPES = new Set([
  'text',
  'search',
  'email',
  'password',
  'tel',
  'url',
  'number',
  'submit',
  'button',
  'reset',
]);

/** How far up to look for the block that lays out an inline element's text. */
const MAX_HOPS = 5;
/** How many items decide whether a list is an Arabic list. */
const LIST_SAMPLE = 30;
/** How much of a list item's text is read to judge its language. */
const ITEM_SAMPLE = 100;
/** How much of a block's text is read to judge its language. */
const BLOCK_SAMPLE = 600;
/** A block is only re-aligned when at least this share of its letters is Arabic. */
const ARABIC_MAJORITY = 0.5;

/** Displays where text simply flows, so making the box right-to-left reorders nothing but text. */
const FLOW_DISPLAYS = new Set(['block', 'inline-block', 'flow-root', 'table-cell', '-webkit-box']);
/** A block holding any of these lays out other blocks, not just a run of text. */
const BLOCK_CHILDREN =
  'address,article,aside,blockquote,details,dialog,dd,div,dl,dt,fieldset,figure,footer,form,' +
  'h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,ul';

/** Blocks a site that labels each block with its own direction (see stampsBlocks) puts a dir on. */
const STAMPED_BLOCKS = 'p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote';
/** How many of a container's blocks are read to tell whether the site labels each one. */
const STAMP_SAMPLE = 200;
/** A container is only taken for one that labels every block when it holds at least this many. */
const STAMP_MIN = 3;
/**
 * How much Arabic makes a guessed left-to-right line among Arabic text right-to-left.
 * Low, because model names are long: "KLEVV CRAS V RGB 32GB (2x16GB) 6000MHz CL28 بسعر
 * 25,499 جنيه أو G.SKILL Trident Z5 …" is an Arabic sentence with a fifth of its letters Arabic.
 */
const ARABIC_PART = 0.15;

/** Elements whose text is not prose: never shown, or code. It says nothing about a block's language. */
const NOT_PROSE = new Set(['script', 'style', 'noscript', 'template', 'pre', 'code', 'kbd', 'samp']);

/**
 * The first `limit` characters of the prose inside `el`. Unlike `textContent` it
 * leaves out scripts, styles and code, and stops reading once it has enough.
 */
export function sampleText(el: Element, limit: number): string {
  let out = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.nodeType === Node.ELEMENT_NODE && NOT_PROSE.has((node as Element).localName)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  let node: Node | null;
  while (out.length < limit && (node = walker.nextNode())) {
    if (node.nodeType === Node.TEXT_NODE) out += (node as Text).data;
  }
  return out.slice(0, limit);
}

/** Text fields whose direction should follow what is typed. */
export function isTextField(el: Element): boolean {
  if (el.localName === 'textarea') return true;
  return el.localName === 'input' && DIR_FIELD_TYPES.has((el as HTMLInputElement).type);
}

/**
 * Form controls whose text lives in a value, label or placeholder rather than in
 * child text nodes. They get the font whether or not they hold Arabic right now.
 */
export function isFontField(el: Element): boolean {
  const name = el.localName;
  if (name === 'textarea' || name === 'select') return true;
  return name === 'input' && FONT_FIELD_TYPES.has((el as HTMLInputElement).type);
}

export function isList(el: Element): boolean {
  return LIST_NAMES.has(el.localName);
}

/** The element's `dir` attribute, lower-cased; null when it has none. */
function dirOf(el: Element): string | null {
  return el.getAttribute('dir')?.trim().toLowerCase() ?? null;
}

/** Verdicts reached during one planning pass, shared by the elements planned in it. */
export interface PlanCache {
  /** isArabicList: a long list's items share one. */
  lists: Map<Element, boolean>;
  /** stampsBlocks, by container. */
  stamps: Map<Element, Stamping>;
}

export function newPlanCache(): PlanCache {
  return { lists: new Map(), stamps: new Map() };
}

/**
 * True when the page labels every block in `scope` with a direction of its own, worked
 * out from the block's words, rather than choosing a direction for its layout. Gemini
 * does this: each paragraph, heading and list gets dir="ltr" or dir="rtl" when it is
 * first shown, from the words that have arrived by then, and keeps it as the answer
 * streams in. A mainly Arabic list whose first item opens with a product name stays
 * left-to-right, and so does a line like "البديل المضمون (Corsair Vengeance …)".
 *
 * Such a page labels every block, and gives some each direction. A site that makes
 * one line left-to-right on purpose (a phone number) labels that line alone.
 */
function stampsBlocks(scope: Element, cache?: PlanCache): Stamping {
  let verdict = cache?.stamps.get(scope);
  if (verdict !== undefined) return verdict;
  const blocks = scope.querySelectorAll(STAMPED_BLOCKS);
  let ltr = 0;
  let rtl = 0;
  verdict = 'yes';
  for (let i = 0; i < blocks.length && i < STAMP_SAMPLE; i++) {
    const dir = dirOf(blocks[i]!);
    if (dir === 'ltr') ltr++;
    else if (dir === 'rtl') rtl++;
    else {
      verdict = 'no';
      break;
    }
  }
  if (verdict === 'yes' && (blocks.length < STAMP_MIN || ltr === 0 || rtl === 0)) verdict = 'unsure';
  cache?.stamps.set(scope, verdict);
  return verdict;
}

/**
 * Whether a container labels every block: "no" when one of its blocks has no dir (no
 * container around it can then label every block either), "unsure" when it is too
 * small to tell or all its labels agree.
 */
type Stamping = 'yes' | 'no' | 'unsure';

/** The nearest ancestor of `el` with a dir of its own, short of the page itself. */
function dirScope(el: Element): Element | null {
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    if (a.hasAttribute('dir')) return a;
  }
  return null;
}

/**
 * True when `el`'s explicit direction is one of a labelling page's guesses (see
 * stampsBlocks). A one-item list tells nothing, so the labelled containers around it
 * are read too.
 */
function isStamped(el: Element, cache?: PlanCache): boolean {
  let scope = dirScope(el);
  for (let hops = 0; scope && hops < CONTEXT_HOPS; hops++, scope = dirScope(scope)) {
    const verdict = stampsBlocks(scope, cache);
    if (verdict !== 'unsure') return verdict === 'yes';
  }
  return false;
}

/** How many labelled ancestors are read to tell whether a block sits among Arabic text. */
const CONTEXT_HOPS = 4;

/**
 * True when one of the nearest labelled ancestors of `el` is mainly Arabic. Not only
 * the nearest: a list whose items open with English titles is itself half English,
 * while the answer around it is Arabic.
 */
function amidArabic(el: Element): boolean {
  let a = dirScope(el);
  for (let hops = 0; a && hops < CONTEXT_HOPS; hops++, a = dirScope(a)) {
    if (arabicShare(sampleText(a, BLOCK_SAMPLE)) >= ARABIC_MAJORITY) return true;
  }
  return false;
}

/**
 * The lists around `el` whose dir is one of a labelling page's guesses and that are not
 * marked yet (see ALIGN_ATTR). Read-only.
 */
export function labelledLists(el: Element, cache?: PlanCache): Element[] {
  const found: Element[] = [];
  for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
    if (isList(a) && a.hasAttribute('dir') && !a.hasAttribute(ALIGN_ATTR) && isStamped(a, cache)) {
      found.push(a);
    }
  }
  return found;
}

/** The value that makes `block` right-to-left, keeping a deliberate alignment. */
function rtlValue(cs: CSSStyleDeclaration): DirectionValue {
  return cs.textAlign !== 'start' && cs.textAlign !== 'left' ? 'rtl-bidi' : 'rtl';
}

/** Displays a guessed direction is overridden on: text and lists, not flex or grid layouts. */
const STAMPED_DISPLAYS = new Set(['block', 'list-item', 'flow-root']);

/**
 * A block with an explicit dir="ltr" or dir="rtl". The site's own choice is respected;
 * only the guesses of a page that labels every block (see stampsBlocks) are corrected.
 */
function planStamped(
  block: Element,
  cs: CSSStyleDeclaration,
  dir: 'ltr' | 'rtl',
  ignoreMarks: boolean,
  cache?: PlanCache,
): DirectionFix | null {
  if (dir === 'ltr') {
    if (!ignoreMarks && block.hasAttribute(DIR_ATTR)) return null;
    if (!STAMPED_DISPLAYS.has(cs.display) || !isStamped(block, cache)) return null;
    const sample = sampleText(block, BLOCK_SAMPLE);
    // No Latin letters at all: not a guess from Latin words but a layout, such as a
    // phone number beside an Arabic label.
    if (!/\p{Script=Latin}/u.test(sample)) return null;
    const share = arabicShare(sample);
    let arabic = share >= ARABIC_MAJORITY;
    // Among Arabic text, a line that opens with Arabic or holds a fair part of it reads
    // as Arabic with English names in it.
    if (!arabic && (share >= ARABIC_PART || startsWithArabic(sample))) arabic = amidArabic(block);
    if (!arabic) return null;
    // Aligned right by Khatt's own rule for a labelled list's items (see ALIGN_ATTR), not by the site.
    const ownAlign = block.parentElement?.localName === 'li' && block.parentElement.parentElement?.hasAttribute(ALIGN_ATTR);
    return { target: block, value: ownAlign ? 'rtl' : rtlValue(cs) };
  }

  // The block is right-to-left already, but a list or container around it may have
  // been guessed left-to-right from its first words. The nearest such one is fixed.
  for (let a = block.parentElement; a && a !== document.body; a = a.parentElement) {
    const d = dirOf(a);
    if (d === null || d === 'rtl') continue;
    if (d !== 'ltr') return null;
    if (!ignoreMarks && a.hasAttribute(DIR_ATTR)) return null;
    const acs = getComputedStyle(a);
    if (!STAMPED_DISPLAYS.has(acs.display) || !isStamped(a, cache)) return null;
    if (arabicShare(sampleText(a, BLOCK_SAMPLE)) < ARABIC_MAJORITY) return null;
    return { target: a, value: rtlValue(acs) };
  }
  return null;
}

/**
 * Decides how to fix the direction of the block that lays out `el`'s Arabic text.
 * Read-only: only computed styles and text are inspected. Returns null when the
 * site already handles direction, or the block is not mainly Arabic.
 *
 * `ignoreMarks` re-plans a block Khatt has already marked (used when re-checking
 * with Khatt's own rules switched off).
 */
export function planDirection(
  el: Element,
  style: CSSStyleDeclaration,
  ignoreMarks = false,
  /** Verdicts already reached in this pass. */
  cache?: PlanCache,
): DirectionFix | null {
  let block = el;
  let cs = style;
  let inlineAuto: Element | undefined;
  for (let hops = 0; cs.display === 'inline' || cs.display === 'contents'; hops++) {
    const inlineDir = dirOf(block);
    if (inlineDir === 'auto') inlineAuto ??= block;
    // An explicit dir on an inline wrapper is the site handling direction itself, and
    // its block is laid out around that: WhatsApp follows the message text with an
    // invisible spacer that keeps it clear of the time, and flipping the block would
    // move the spacer to the wrong side.
    else if (inlineDir !== null) return null;
    const parent = block.parentElement;
    if (!parent || hops >= MAX_HOPS) return null;
    block = parent;
    cs = getComputedStyle(block);
  }

  // Never touch the page-level layout.
  if (block === document.body || block === document.documentElement) return null;
  // An explicit dir="ltr" or dir="rtl" is the site's decision and is respected, unless
  // it is one of the guesses of a page that labels every block.
  const dir = dirOf(block);
  if (dir === 'ltr' || dir === 'rtl') return planStamped(block, cs, dir, ignoreMarks, cache);
  if (dir !== null && dir !== 'auto') return null;
  if (!ignoreMarks && block.hasAttribute(DIR_ATTR)) return null;
  if (cs.direction === 'rtl') return null;

  // An Arabic word inside an English paragraph, or one Arabic link in a row of links,
  // must not flip the whole block: it has to be mainly Arabic.
  const sample = sampleText(block, BLOCK_SAMPLE);
  if (arabicShare(sample) < ARABIC_MAJORITY) return null;

  // Centered or otherwise deliberately aligned text keeps its alignment.
  const aligned = cs.textAlign !== 'start' && cs.textAlign !== 'left';

  // dir="auto" asks the browser to guess from the first letter alone. A mainly Arabic
  // text that opens with a Latin word ("Claude …") is guessed left-to-right, which
  // scrambles every line. Here the guess is known to be wrong, so it is overridden.
  // A block that carries dir="auto" itself was already going to be flipped as a whole
  // by the browser whenever its text opened with Arabic, so flipping it is what the
  // site asked for, whatever it lays out.
  if (dir === 'auto') return { target: block, value: aligned ? 'rtl-bidi' : 'rtl' };
  // The block of an inline dir="auto" wrapper made no such choice: it is only flipped
  // along with the wrapper when that reorders nothing but text.
  const flows = FLOW_DISPLAYS.has(cs.display) && !block.querySelector(BLOCK_CHILDREN);
  if (inlineAuto) {
    if (!flows) return { target: inlineAuto, value: 'rtl-bidi' };
    return { target: block, value: aligned ? 'rtl-bidi' : 'rtl', also: inlineAuto };
  }
  if (aligned) {
    // plaintext takes the direction from the first letter. When that is Arabic it is
    // right-to-left already; a mainly Arabic run of text that opens with a Latin word
    // would be laid out left-to-right, so it is made right-to-left as a whole. Not for
    // "end" alignment, which right-to-left would move to the other side.
    const flip = flows && cs.textAlign !== 'end' && !startsWithArabic(sample);
    return { target: block, value: flip ? 'rtl-bidi' : 'bidi' };
  }

  if (cs.display === 'list-item') {
    const list = block.parentElement;
    if (list && isList(list) && !list.hasAttribute('dir') && arabicListCached(list, cache?.lists)) {
      return { target: list, value: 'rtl' };
    }
    // A lone Arabic item in another list: keep its bullet where the list puts it.
    return { target: block, value: 'auto' };
  }

  // A block of running text that is mainly Arabic is right-to-left as a whole, so lines
  // that happen to start with a Latin word or a symbol are not laid out backwards.
  if (flows) return { target: block, value: 'rtl' };
  // A container of other blocks: direction would be inherited by all of them, so only
  // its own paragraphs are fixed, each by its first letter.
  return { target: block, value: 'auto' };
}

function arabicListCached(list: Element, cache?: Map<Element, boolean>): boolean {
  let verdict = cache?.get(list);
  if (verdict === undefined) {
    verdict = isArabicList(list);
    cache?.set(list, verdict);
  }
  return verdict;
}

/**
 * A list is flipped as a whole (so its bullets move) when most of its items are
 * mainly Arabic — including ones that open with a Latin name ("iPhone …").
 * Evaluated fresh every time: lists grow while a page loads.
 */
export function isArabicList(list: Element): boolean {
  let items = 0;
  let arabic = 0;
  for (const child of list.children) {
    if (child.localName !== 'li') continue;
    if (++items > LIST_SAMPLE) break;
    if (arabicShare(sampleText(child, ITEM_SAMPLE)) >= ARABIC_MAJORITY) arabic++;
  }
  return items > 0 && arabic * 2 >= items;
}
