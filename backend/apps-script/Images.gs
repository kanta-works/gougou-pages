// 兩種圖片共用檢查。不接受 Data URL、外部網址、任意檔名或無效的 Base64。
function imageBytes_(image, maxBytes) {
  const data = image && image.data;
  const invalid = '請提供有效的 JPG、PNG 或 WebP 圖片。';
  requireValue_(
    typeof data === 'string' &&
      data.length > 0 &&
      data.length <= Math.ceil(maxBytes / 3) * 4 &&
      data.length % 4 === 0 &&
      !/[^A-Za-z0-9+/=]/.test(data) &&
      !data.slice(0, -2).includes('='),
    invalid,
  );
  let bytes;
  try {
    bytes = Utilities.base64Decode(data);
  } catch (_) {
    requireValue_(false, invalid);
  }
  requireValue_(
    bytes.length <= maxBytes && bytes.length >= 12 && Utilities.base64Encode(bytes) === data,
    invalid,
  );

  // Apps Script 的 Byte 為帶正負號整數。比對魔術碼前先轉回 0 至 255。
  const matches = (offset, values) =>
    values.every((value, index) => (bytes[offset + index] & 255) === value);
  const size = bytes.length;
  const jpg =
    image.type === 'image/jpeg' && matches(0, [255, 216, 255]) && matches(size - 2, [255, 217]);
  const png =
    image.type === 'image/png' &&
    size >= 45 &&
    matches(0, [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]) &&
    matches(size - 8, [73, 69, 78, 68, 174, 66, 96, 130]);
  const webp =
    image.type === 'image/webp' &&
    size >= 20 &&
    matches(0, [82, 73, 70, 70]) &&
    matches(8, [87, 69, 66, 80, 86, 80, 56]) &&
    [32, 76, 88].includes(bytes[15]) &&
    matches(
      4,
      [0, 8, 16, 24].map((shift) => ((size - 8) >>> shift) & 255),
    );
  requireValue_(jpg || png || webp, invalid);
  return bytes;
}

// 僅由受信任的資料列提供檔案 ID。即使檔案搬家或權限被手動更改，也不得跨資料夾讀取。
function safeFile_(kind, fileId) {
  const invalid = '找不到可安全讀取的私人檔案。';
  requireValue_(
    (kind === 'requests' || kind === 'works') &&
      typeof fileId === 'string' &&
      /^[A-Za-z0-9_-]+$/.test(fileId),
    invalid,
  );
  return insideRoot_(DriveApp.getFileById(fileId), privateFolder_(kind));
}
