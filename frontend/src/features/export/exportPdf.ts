// บันทึก PDF เป็นไฟล์ดาวน์โหลด: วาดตารางแบบเดียวกับ PNG แล้ววางลงกระดาษ A4 หน้าเดียว
// ใช้บน iPhone/iPad เพราะ Safari บน iOS ไม่เปิดหน้าต่างพิมพ์ ถ้า window.print() ไม่ได้ถูกเรียกทันทีตอนแตะ
// เนื้อหาใน PDF เป็นภาพ จึงเลือกหรือค้นหาข้อความไม่ได้

import { download } from "./download.ts";
import { type Header, renderBoard } from "./exportPng.ts";

/** ขนาด A4 หน่วย pt (1/72 นิ้ว) */
const A4_LONG = 842;
const A4_SHORT = 595;
const MARGIN = 20;

export const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // iPadOS แจ้งตัวเป็น Mac แต่มีจอสัมผัส
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export async function exportPdf({ fileName, ...header }: Header & { fileName: string }) {
  const canvas = await renderBoard(header, { light: true });
  const jpeg = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.92));
  if (!jpeg) throw new Error("เบราว์เซอร์สร้างไฟล์ไม่สำเร็จ");
  download(pdfFromJpeg(new Uint8Array(await jpeg.arrayBuffer()), canvas.width, canvas.height), fileName);
}

/** PDF หน้าเดียวที่มีภาพ JPEG ภาพเดียววางกลางหน้า กระดาษหันตามรูปทรงของภาพ */
function pdfFromJpeg(jpeg: Uint8Array<ArrayBuffer>, w: number, h: number) {
  const [pw, ph] = w >= h ? [A4_LONG, A4_SHORT] : [A4_SHORT, A4_LONG];
  const s = Math.min((pw - MARGIN * 2) / w, (ph - MARGIN * 2) / h);
  const n = (v: number) => v.toFixed(2);
  const draw = `q ${n(w * s)} 0 0 ${n(h * s)} ${n((pw - w * s) / 2)} ${n((ph - h * s) / 2)} cm /Im0 Do Q`;

  const enc = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const offsets: number[] = [];
  let size = 0;
  const put = (p: string | Uint8Array<ArrayBuffer>) => {
    const b = typeof p === "string" ? enc.encode(p) : p;
    parts.push(b);
    size += b.length;
  };
  /** อ็อบเจกต์ลำดับถัดไป เลขอ็อบเจกต์เริ่มที่ 1 ตามลำดับที่เรียก */
  const obj = (dict: string, stream?: Uint8Array<ArrayBuffer>) => {
    offsets.push(size);
    put(`${offsets.length} 0 obj\n${dict}\n`);
    if (stream) {
      put("stream\n");
      put(stream);
      put("\nendstream\n");
    }
    put("endobj\n");
  };

  put("%PDF-1.4\n");
  obj("<< /Type /Catalog /Pages 2 0 R >>");
  obj("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );
  obj(
    `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
    jpeg,
  );
  const content = enc.encode(draw);
  obj(`<< /Length ${content.length} >>`, content);

  const xref = size;
  // แต่ละบรรทัดของ xref ต้องยาว 20 ไบต์พอดี
  const rows = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  put(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows}`);
  put(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}
