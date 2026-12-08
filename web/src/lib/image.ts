// Image preparation for the beheerpaneel, done in the browser before the file goes to Supabase Storage:
// rotate per EXIF, cut away uniform borders on product packshots (white studio background or transparent padding),
// scale down to the size the shop uses and encode as WebP (PNG/JPEG fallback when the browser can't encode WebP).
// Storage itself enforces the size limit and allowed types again, and only staff may upload (bucket policies).

export type ImageKind = 'products' | 'categories' | 'banners' | 'site';
export interface PreparedImage { blob: Blob; ext: string; width: number; height: number; hasAlpha: boolean }

const MAX: Record<ImageKind, { w: number; h: number }> = {
  products: { w: 900, h: 900 }, categories: { w: 900, h: 900 }, banners: { w: 1600, h: 900 }, site: { w: 1600, h: 1600 },
};

async function decode(file: Blob): Promise<ImageBitmap> {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return await createImageBitmap(img);
  } finally { URL.revokeObjectURL(url); }
}

/** Bounding box of the pixels that differ from the corner colour (threshold like sharp.trim). */
function contentBox(data: Uint8ClampedArray, w: number, h: number, threshold = 12) {
  const at = (x: number, y: number) => (y * w + x) * 4;
  const bg = Array.from(data.slice(0, 4));
  const differs = (i: number) => {
    if (bg[3]! < 16) return data[i + 3]! > 16;              // transparent background: any visible pixel counts
    return Math.abs(data[i]! - bg[0]!) > threshold || Math.abs(data[i + 1]! - bg[1]!) > threshold ||
      Math.abs(data[i + 2]! - bg[2]!) > threshold || Math.abs(data[i + 3]! - bg[3]!) > threshold;
  };
  let top = -1, bottom = -1, left = w, right = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!differs(at(x, y))) continue;
    if (top < 0) top = y;
    bottom = y;
    if (x < left) left = x;
    if (x > right) right = x;
  }
  if (top < 0) return null;
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareImage(file: File, kind: ImageKind): Promise<PreparedImage> {
  const bmp = await decode(file);
  let src = document.createElement('canvas');
  src.width = bmp.width; src.height = bmp.height;
  let ctx = src.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  let pixels = ctx.getImageData(0, 0, src.width, src.height).data;

  if (kind === 'products' && src.width * src.height <= 40_000_000) {
    const box = contentBox(pixels, src.width, src.height);
    if (box && (box.w < src.width || box.h < src.height)) {
      const cut = document.createElement('canvas');
      cut.width = box.w; cut.height = box.h;
      cut.getContext('2d')!.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      src = cut;
      ctx = src.getContext('2d', { willReadFrequently: true })!;
      pixels = ctx.getImageData(0, 0, src.width, src.height).data;
    }
  }
  let hasAlpha = false;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! < 255) { hasAlpha = true; break; }

  const max = MAX[kind];
  const scale = Math.min(1, max.w / src.width, max.h / src.height);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(src.width * scale));
  out.height = Math.max(1, Math.round(src.height * scale));
  const octx = out.getContext('2d')!;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(src, 0, 0, out.width, out.height);

  let blob = await toBlob(out, 'image/webp', 0.86);
  let ext = 'webp';
  if (!blob || blob.type !== 'image/webp') {
    blob = hasAlpha ? await toBlob(out, 'image/png') : await toBlob(out, 'image/jpeg', 0.88);
    ext = hasAlpha ? 'png' : 'jpg';
  }
  if (!blob) throw new Error('Dit bestand kon niet als afbeelding worden gelezen.');
  return { blob, ext, width: out.width, height: out.height, hasAlpha };
}
