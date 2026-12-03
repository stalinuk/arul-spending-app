// Reads the text of a PDF with Mozilla pdf.js (vendor/pdfjs, Apache-2.0), entirely on this device:
// the file is never sent anywhere. pdf.js is loaded only when a PDF is uploaded.

let lib;
async function loadPdfJs() {
  if (!lib) {
    lib = await import('../vendor/pdfjs/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return lib;
}

export class PdfPasswordError extends Error {
  constructor(wrong) {
    super(wrong ? 'That password is not right.' : 'This PDF is protected with a password.');
    this.name = 'PdfPasswordError';
    this.wrong = wrong;
  }
}

/**
 * Returns the text pieces of each page: [[{ str, x, y, w, h }]] in PDF units (y grows upwards).
 * Throws PdfPasswordError when the PDF needs a password (or the one given is wrong).
 */
export async function pdfTextItems(bytes, password) {
  const pdfjs = await loadPdfJs();
  // pdf.js takes ownership of the buffer it is given, so pass a copy (the bytes may be needed again for a password retry).
  const task = pdfjs.getDocument({ data: bytes.slice(), password, isEvalSupported: false, verbosity: 0 });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    if (err?.name === 'PasswordException') throw new PdfPasswordError(err.code === 2 && password != null);
    throw new Error('This PDF could not be opened. It may be damaged, or not really a PDF.');
  }
  try {
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(content.items.filter((i) => i.str && i.str.trim()).map((i) => {
        const [, , c, d, x, y] = i.transform;
        return { str: i.str, x, y, w: i.width, h: Math.hypot(c, d) || i.height || 10 };
      }));
      page.cleanup();
    }
    return pages;
  } finally {
    task.destroy();
  }
}
