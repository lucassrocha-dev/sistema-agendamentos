// Reduz uma foto no próprio aparelho antes de enviar: foto de celular costuma ter 3–8 MB, e a API aceita
// logo até 256 KB e banner até 1,5 MB. A imagem é redesenhada num canvas (isso também descarta metadados
// como localização GPS da foto). Se já for pequena o bastante, vai como está.
export async function shrinkImage(file: File, opts: { maxWidth: number; maxBytes: number }): Promise<Blob> {
  const okType = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);
  if (okType && file.size <= opts.maxBytes) {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (bmp && bmp.width <= opts.maxWidth) { bmp.close(); return file; }
    bmp?.close();
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, opts.maxWidth / bmp.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  for (const q of [0.86, 0.76, 0.64, 0.5]) {
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', q));
    if (blob && blob.size <= opts.maxBytes) return blob;
  }
  throw new Error('Não conseguimos reduzir esta imagem. Tente uma foto menor.');
}
