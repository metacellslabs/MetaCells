import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isUnsupportedHtml2CanvasColorError,
  normalizeHtml2CanvasColor,
  sanitizeHtml2CanvasClone,
  withSanitizedHtml2CanvasTarget,
} from '../imports/ui/metacell/runtime/html2canvas-color-sanitizer.js';

function createElement(className = '') {
  const children = [];
  const element = {
    className,
    children,
    attributes: {},
    clientWidth: 120,
    clientHeight: 40,
    scrollWidth: 120,
    scrollHeight: 40,
    scrollLeft: 0,
    scrollTop: 0,
    parentNode: null,
    style: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    appendChild(child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const index = children.indexOf(child);
      if (index !== -1) children.splice(index, 1);
      child.parentNode = null;
      return child;
    },
    cloneNode(deep) {
      const clone = createElement(this.className);
      clone.ownerDocument = this.ownerDocument;
      clone.clientWidth = this.clientWidth;
      clone.clientHeight = this.clientHeight;
      clone.scrollWidth = this.scrollWidth;
      clone.scrollHeight = this.scrollHeight;
      if (deep) {
        this.children.forEach((child) => clone.appendChild(child.cloneNode(true)));
      }
      return clone;
    },
    querySelectorAll() {
      return children.reduce(
        (result, child) => result.concat(child, child.querySelectorAll()),
        [],
      );
    },
  };
  return element;
}

test('normalizeHtml2CanvasColor converts CSS color function to rgb syntax', () => {
  assert.equal(
    normalizeHtml2CanvasColor('color(srgb 0.5 0.25 1)', '#000'),
    'rgb(128, 64, 255)',
  );
  assert.equal(
    normalizeHtml2CanvasColor('color(display-p3 100% 50% 0% / 40%)', '#000'),
    'rgba(255, 128, 0, 0.4)',
  );
});

test('normalizeHtml2CanvasColor falls back for unsupported color expressions', () => {
  assert.equal(
    normalizeHtml2CanvasColor('color-mix(in srgb, red 20%, white)', '#fff'),
    '#fff',
  );
  assert.equal(normalizeHtml2CanvasColor('rgb(1, 2, 3)', '#fff'), 'rgb(1, 2, 3)');
});

test('sanitizeHtml2CanvasClone replaces unsupported paint values on cloned tree', () => {
  const sourceRoot = createElement('source-root');
  const sourceChild = sourceRoot.appendChild(createElement('source-child'));
  const clonedRoot = createElement('cloned-root');
  const clonedChild = clonedRoot.appendChild(createElement('cloned-child'));
  const styleByElement = new Map([
    [
      sourceRoot,
      {
        color: 'color(srgb 0 0 0)',
        backgroundColor: 'color(srgb 1 1 1)',
        borderTopColor: 'color-mix(in srgb, red 20%, white)',
        borderRightColor: 'rgba(1, 2, 3, 0.5)',
        borderBottomColor: '',
        borderLeftColor: '',
        caretColor: '',
        fill: '',
        outlineColor: '',
        stroke: '',
        textDecorationColor: '',
        backgroundImage: 'linear-gradient(color(srgb 1 0 0), white)',
        boxShadow: '0 1px 2px color(srgb 0 0 0 / 40%)',
        textShadow: 'none',
      },
    ],
    [
      sourceChild,
      {
        color: 'rgb(10, 20, 30)',
        backgroundColor: 'color(srgb 0.25 0.5 0.75 / 50%)',
        borderTopColor: '',
        borderRightColor: '',
        borderBottomColor: '',
        borderLeftColor: '',
        caretColor: '',
        fill: '',
        outlineColor: '',
        stroke: '',
        textDecorationColor: '',
        backgroundImage: 'none',
        boxShadow: 'none',
        textShadow: '0 1px 1px rgb(0, 0, 0)',
      },
    ],
  ]);
  sourceRoot.ownerDocument = {
    defaultView: {
      getComputedStyle(element) {
        return styleByElement.get(element);
      },
    },
  };
  sourceChild.ownerDocument = sourceRoot.ownerDocument;

  sanitizeHtml2CanvasClone({}, sourceRoot, clonedRoot);

  assert.equal(clonedRoot.style.color, 'rgb(0, 0, 0)');
  assert.equal(clonedRoot.style.backgroundColor, 'rgb(255, 255, 255)');
  assert.equal(clonedRoot.style.borderTopColor, 'transparent');
  assert.equal(clonedRoot.style.borderRightColor, 'rgba(1, 2, 3, 0.5)');
  assert.equal(clonedRoot.style.backgroundImage, 'none');
  assert.equal(clonedRoot.style.boxShadow, 'none');
  assert.equal(clonedChild.style.color, 'rgb(10, 20, 30)');
  assert.equal(clonedChild.style.backgroundColor, 'rgba(64, 128, 191, 0.5)');
  assert.equal(clonedChild.style.textShadow, '0 1px 1px rgb(0, 0, 0)');
});

test('withSanitizedHtml2CanvasTarget provides temporary sanitized clone', async () => {
  const sourceRoot = createElement('source-root');
  const sourceChild = sourceRoot.appendChild(createElement('source-child'));
  const body = createElement('body');
  const ownerDocument = {
    body,
    defaultView: {
      getComputedStyle(element) {
        if (element === sourceRoot) {
          return {
            color: 'color(srgb 1 0 0)',
            backgroundColor: 'color-mix(in srgb, red 20%, white)',
            borderTopColor: '',
            borderRightColor: '',
            borderBottomColor: '',
            borderLeftColor: '',
            caretColor: '',
            fill: '',
            outlineColor: '',
            stroke: '',
            textDecorationColor: '',
            backgroundImage: 'none',
            boxShadow: 'none',
            textShadow: 'none',
          };
        }
        if (element === sourceChild) {
          return {
            color: 'rgb(1, 2, 3)',
            backgroundColor: 'color(srgb 0 1 0)',
            borderTopColor: '',
            borderRightColor: '',
            borderBottomColor: '',
            borderLeftColor: '',
            caretColor: '',
            fill: '',
            outlineColor: '',
            stroke: '',
            textDecorationColor: '',
            backgroundImage: 'none',
            boxShadow: 'none',
            textShadow: 'none',
          };
        }
        return {};
      },
    },
  };
  sourceRoot.ownerDocument = ownerDocument;
  sourceChild.ownerDocument = ownerDocument;

  const clonedBackground = await withSanitizedHtml2CanvasTarget(sourceRoot, async (clone) => {
    assert.notEqual(clone, sourceRoot);
    assert.equal(body.children.includes(clone), true);
    assert.equal(clone.style.color, 'rgb(255, 0, 0)');
    assert.equal(clone.style.backgroundColor, 'transparent');
    return clone.querySelectorAll()[0].style.backgroundColor;
  });

  assert.equal(clonedBackground, 'rgb(0, 255, 0)');
  assert.equal(body.children.length, 0);
});

test('isUnsupportedHtml2CanvasColorError detects html2canvas color parser errors', () => {
  assert.equal(
    isUnsupportedHtml2CanvasColorError(
      new Error('Attempting to parse an unsupported color function "color"'),
    ),
    true,
  );
  assert.equal(isUnsupportedHtml2CanvasColorError(new Error('network failed')), false);
});
