import { ocrWordSeparator, type OcrPage } from '../../shared';

export function renderOcrTextLayer(container: HTMLElement, page: OcrPage, width: number, height: number) {
  container.replaceChildren();
  container.dataset.ocr = 'true';
  container.dataset.confidence = String(page.confidence);
  const measure = document.createElement('canvas').getContext('2d');
  const fragment = document.createDocumentFragment();
  page.words.forEach((word, index) => {
    const span = document.createElement('span');
    const fontSize = Math.max(1, word.rect.height * height);
    const font = `${fontSize}px sans-serif`;
    if (measure) measure.font = font;
    const measured = measure?.measureText(word.text).width || fontSize;
    span.textContent = word.text + ocrWordSeparator(word, page.words[index + 1]);
    span.style.left = `${word.rect.x * 100}%`;
    span.style.top = `${word.rect.y * 100}%`;
    span.style.font = font;
    span.style.lineHeight = '1';
    span.style.transform = `scaleX(${word.rect.width * width / measured})`;
    span.dataset.ocrWord = String(index);
    fragment.appendChild(span);
  });
  container.appendChild(fragment);
}
