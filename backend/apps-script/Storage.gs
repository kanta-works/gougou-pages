// 所有資料固定寫入專屬的兩欄工作表，第一欄有固定字首，第二欄一律從 JSON 物件開始。
// 訪客文字即使以等號開頭，也不會成為工作表公式。
const TABLES_ = ['Settings', 'Works', 'PublishJobs', 'Requests', 'History'];
function restricted_(item) {
  requireValue_(
    !item.isTrashed() &&
      item.getSharingAccess() === DriveApp.Access.PRIVATE &&
      !item.getEditors().length &&
      !item.getViewers().length,
    '私人儲存空間的權限異常，請聯絡維護者。',
    'CONFIG',
  );
  return item;
}

function insideRoot_(item, root) {
  const parents = item.getParents();
  requireValue_(
    parents.hasNext() && parents.next().getId() === root.getId() && !parents.hasNext(),
    '資料已移出專用目錄，請檢查雲端硬碟。',
    'CONFIG',
  );
  return restricted_(item);
}

// 只信任指定的專案目錄，不依名稱搜尋，不搬動雲端硬碟裡的其他檔案。
// 獨立 Apps Script 本身也必須位於同一個目錄，且不得分享。
function projectFolder_() {
  const project = restricted_(DriveApp.getFolderById(setting_('PROJECT_FOLDER_ID')));
  requireValue_(
    project.getId() !== DriveApp.getRootFolder().getId(),
    '請指定專案資料夾，不可使用「我的雲端硬碟」根目錄。',
    'CONFIG',
  );
  insideRoot_(DriveApp.getFileById(ScriptApp.getScriptId()), project);
  return project;
}

function privateRoot_() {
  const project = projectFolder_();
  return insideRoot_(DriveApp.getFolderById(setting_('ROOT_FOLDER_ID')), project);
}
function privateFolder_(kind) {
  requireValue_(['works', 'requests'].includes(kind), '無此儲存區。', 'CONFIG');
  const id = setting_(kind === 'works' ? 'WORKS_FOLDER_ID' : 'REQUESTS_FOLDER_ID');
  requireValue_(
    id !== setting_(kind === 'works' ? 'REQUESTS_FOLDER_ID' : 'WORKS_FOLDER_ID'),
    '作品和委託須分開存放。',
    'CONFIG',
  );
  return insideRoot_(DriveApp.getFolderById(id), privateRoot_());
}

// 在同一個 Apps Script 執行中只開啟一次，下一次請求仍會重新核對 Drive 權限。
let activeBook_;
function flushStorage_() {
  if (activeBook_) SpreadsheetApp.flush();
}

function database_() {
  if (!activeBook_) {
    const id = setting_('DATABASE_ID');
    const file = insideRoot_(DriveApp.getFileById(id), privateRoot_());
    requireValue_(
      file.getMimeType() === 'application/vnd.google-apps.spreadsheet',
      '管理資料檔案必須是 Google 試算表。',
      'CONFIG',
    );
    activeBook_ = SpreadsheetApp.openById(id);
  }
  return activeBook_;
}
function table_(name) {
  requireValue_(TABLES_.includes(name), '資料表設定有誤。', 'CONFIG');
  const sheet = database_().getSheetByName(name);
  requireValue_(sheet && sheet.getLastRow() >= 1, '資料表未完成初始化。', 'CONFIG');
  return sheet;
}
function sheetRows_(name) {
  const sheet = table_(name);
  const count = sheet.getLastRow() - 1;
  if (!count) return [];
  return sheet
    .getRange(2, 1, count, 2)
    .getValues()
    .map(([key, value]) => {
      requireValue_(typeof key === 'string' && key.startsWith('k:'), '資料格式有誤。', 'CONFIG');
      return { key: key.slice(2), data: JSON.parse(value) };
    });
}
function rowPosition_(sheet, key) {
  const n = sheet.getLastRow() - 1;
  if (!n) return 0;
  const found = sheet
    .getRange(2, 1, n, 1)
    .createTextFinder('k:' + key)
    .matchEntireCell(true)
    .matchCase(true)
    .useRegularExpression(false)
    .findNext();
  return found ? found.getRow() : 0;
}
function readRow_(name, key) {
  const sheet = table_(name);
  const row = rowPosition_(sheet, key);
  return row ? JSON.parse(sheet.getRange(row, 2).getValue()) : null;
}
function writeRow_(name, key, data) {
  const value = JSON.stringify(data);
  requireValue_(
    typeof key === 'string' &&
      key.length &&
      key.length <= 256 &&
      value.startsWith('{') &&
      value.length <= 48000,
    '無法儲存這筆資料。',
  );
  const sheet = table_(name);
  const row = rowPosition_(sheet, key) || sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);
  sheet.getRange(row, 1, 1, 2).setValues([['k:' + key, value]]);
}

// 限部署者在 Apps Script 編輯器執行，不公開為 Web App 動作。
// 每一個資源建立後立即記下 ID。重跑會檢查舊資源，不重建或覆蓋既有資料。
function setupGougou_() {
  return lock_(() => {
    const project = projectFolder_();
    const config = PropertiesService.getScriptProperties();
    const rootId = setting_('ROOT_FOLDER_ID', true);
    const worksId = setting_('WORKS_FOLDER_ID', true);
    const requestsId = setting_('REQUESTS_FOLDER_ID', true);
    const dbId = setting_('DATABASE_ID', true);
    requireValue_(
      rootId || (!worksId && !requestsId && !dbId),
      '私人資料目錄設定缺失，請先核對既有儲存位置。',
      'CONFIG',
    );
    requireValue_(!worksId || worksId !== requestsId, '作品和委託須分開存放。', 'CONFIG');

    // 先核對所有已記錄的資源，再補建缺項。若設定與實際位置不同，不移動或替換原有資料。
    if (!rootId)
      config.setProperty('ROOT_FOLDER_ID', project.createFolder('gougou-pages 私人資料').getId());
    const root = privateRoot_();
    if (worksId) insideRoot_(DriveApp.getFolderById(worksId), root);
    if (requestsId) insideRoot_(DriveApp.getFolderById(requestsId), root);
    activeBook_ = undefined;
    if (dbId) database_();

    if (!worksId) config.setProperty('WORKS_FOLDER_ID', root.createFolder('作品暫存').getId());
    if (!requestsId)
      config.setProperty('REQUESTS_FOLDER_ID', root.createFolder('委託附件').getId());
    privateFolder_('works');
    privateFolder_('requests');
    if (!dbId) {
      // SpreadsheetApp.create 會先把檔案放在個人根目錄。Drive v3 可在建立時指定唯一父層。
      const book = Drive.Files.create({
        name: 'gougou-pages 管理資料',
        mimeType: 'application/vnd.google-apps.spreadsheet',
        parents: [root.getId()],
      });
      requireValue_(
        book && typeof book.id === 'string' && book.id,
        '未取得管理試算表 ID。',
        'CONFIG',
      );
      config.setProperty('DATABASE_ID', book.id);
    }
    const db = database_();
    for (const name of TABLES_) {
      let sheet = db.getSheetByName(name);
      if (!sheet) sheet = db.insertSheet(name);
      if (!sheet.getLastRow()) {
        sheet.getRange(1, 1, 1, 2).setValues([['key', 'recordJson']]);
        sheet.setFrozenRows(1);
      }
      requireValue_(
        sheet.getRange(1, 1, 1, 2).getValues()[0].join('|') === 'key|recordJson',
        '工作表欄位不符合預期。',
        'CONFIG',
      );
    }
    if (!readRow_('Settings', 'seeded')) {
      for (const work of ORIGINAL_WORKS_) {
        if (!readRow_('Works', work.id))
          writeRow_('Works', work.id, { id: work.id, published: work, revision: 1 });
      }
      writeRow_('Settings', 'seeded', { at: new Date().toISOString() });
    }
    if (!readRow_('Settings', 'commission'))
      writeRow_('Settings', 'commission', { open: false, revision: 0 });
    if (!ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'cleanupGougou_'))
      ScriptApp.newTrigger('cleanupGougou_').timeBased().everyDays(1).create();
    return { initialized: true };
  });
}

function cleanupGougou_() {
  cleanupRequestFiles_();
  cleanupWorks_();
}
