const workspaceBackupMenu = document.querySelector('.workspaceBackupMenu');
const workspaceBackupFile = document.querySelector('#workspaceBackupFile');

function saveDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function exportWorkspaceBackup() {
  try {
    persist();
    const storage = Object.create(null);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      storage[key] = localStorage.getItem(key);
    }

    const index = portableMapStore ? await portableMapStore.list() : await legacyAllMaps();
    const maps = [];
    for (const item of index) {
      const map = await getMap(item.id);
      if (!map?.blob) continue;
      maps.push({
        id: map.id,
        name: map.name || item.name || 'Моя карта',
        type: map.blob.type || 'image/jpeg',
        image: await blobAsDataUrl(map.blob)
      });
    }

    const archive = {
      format: 'shtab-caller-workspace',
      version: 1,
      exportedAt: new Date().toISOString(),
      storage,
      maps
    };
    const date = new Date().toISOString().slice(0, 10);
    saveDownload(new Blob([JSON.stringify(archive)], { type: 'application/json;charset=utf-8' }), `SHTAB-workspace-${date}.json`);
    document.querySelector('#savestatus').textContent = `Архив сохранён · ${Object.keys(storage).length} записей · ${maps.length} карт`;
    workspaceBackupMenu.open = false;
    toast(`Полная копия готова · планов: ${Object.keys(storage).filter(key => key.startsWith('tactics:') && !key.startsWith('tactics-list:')).length} · карт: ${maps.length}`);
  } catch (error) {
    toast('Не удалось создать архив: ' + (error?.message || 'ошибка чтения данных'));
  }
}

function validateWorkspaceBackup(value) {
  if (!value || value.format !== 'shtab-caller-workspace' || value.version !== 1) {
    throw new Error('Это не архив Caller Desk или его версия не поддерживается');
  }
  if (!value.storage || typeof value.storage !== 'object' || Array.isArray(value.storage) || !Array.isArray(value.maps)) {
    throw new Error('В архиве отсутствуют данные планов или карт');
  }
  const stored = Object.entries(value.storage);
  if (stored.some(([key, data]) => typeof key !== 'string' || typeof data !== 'string')) {
    throw new Error('Архив содержит повреждённые записи');
  }
  const allowedKey = key => /^tactics(?:-list)?:/.test(key) || /^activePlan:/.test(key) || key === sharedTeamKey || key === 'callerHudDock' || key === 'callerToolFavorites';
  if (stored.some(([key]) => !allowedKey(key))) {
    throw new Error('В архиве есть неизвестные данные приложения');
  }
  for (const map of value.maps) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(map?.id || '')) || typeof map.image !== 'string' || !map.image.startsWith('data:image/')) {
      throw new Error('Архив содержит некорректную пользовательскую карту');
    }
  }
  if (new Set(value.maps.map(map => map.id)).size !== value.maps.length) {
    throw new Error('В архиве повторяются идентификаторы пользовательских карт');
  }
  return value;
}

async function restoreWorkspaceBackup(value) {
  const archive = validateWorkspaceBackup(value);
  const plans = Object.keys(archive.storage).filter(key => key.startsWith('tactics:') && !key.startsWith('tactics-list:')).length;
  const roster = (() => {
    try { return JSON.parse(archive.storage[sharedTeamKey] || 'null'); } catch { return null; }
  })();
  const members = Array.isArray(roster?.squads) ? roster.squads.reduce((count, squad) => count + (squad.members?.length || 0), 0) : 0;
  const confirmed = confirm(
    `Восстановить архив Caller Desk?\n\n` +
    `Планов: ${plans}\nБойцов в общем составе: ${members}\nПользовательских карт: ${archive.maps.length}\n\n` +
    `Текущие локальные планы, составы и карты будут заменены данными архива. ` +
    `Если они нужны, сначала создай для них отдельную резервную копию.`
  );
  if (!confirmed) return;

  try {
    const importedMaps = await Promise.all(archive.maps.map(async map => ({
      id: map.id,
      name: String(map.name || 'Моя карта').slice(0, 160),
      blob: await fetch(map.image).then(response => {
        if (!response.ok) throw new Error('Не удалось прочитать подложку ' + map.name);
        return response.blob();
      })
    })));
    const previousMaps = portableMapStore ? await portableMapStore.list() : await legacyAllMaps();
    const previousMapData = new Map();
    for (const item of previousMaps) {
      const oldMap = await getMap(item.id);
      if (oldMap) previousMapData.set(item.id, oldMap);
    }
    const importedIds = new Set(importedMaps.map(map => map.id));
    const previousStorage = Object.create(null);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      previousStorage[key] = localStorage.getItem(key);
    }
    try {
      for (const map of importedMaps) await putMap(map);
      localStorage.clear();
      for (const [key, data] of Object.entries(archive.storage)) localStorage.setItem(key, data);
    } catch (error) {
      localStorage.clear();
      for (const [key, data] of Object.entries(previousStorage)) localStorage.setItem(key, data);
      for (const map of importedMaps) {
        const previous = previousMapData.get(map.id);
        if (previous) await putMap(previous);
        else await deleteMap(map.id);
      }
      throw error;
    }

    for (const map of previousMaps) {
      if (!importedIds.has(map.id)) {
        try { await deleteMap(map.id); } catch (error) { console.warn('Не удалось удалить прежнюю пользовательскую карту', map.id, error); }
      }
    }
    workspaceBackupMenu.open = false;
    toast('Архив восстановлен · приложение перезапускается');
    setTimeout(() => location.reload(), 500);
  } catch (error) {
    toast('Не удалось восстановить архив: ' + (error?.message || 'ошибка записи данных'));
  }
}

document.querySelector('#exportWorkspace').onclick = exportWorkspaceBackup;
document.querySelector('#importWorkspace').onclick = () => workspaceBackupFile.click();
workspaceBackupFile.onchange = async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    await restoreWorkspaceBackup(JSON.parse(await file.text()));
  } catch (error) {
    toast(error?.message || 'Не удалось прочитать архив');
  } finally {
    event.target.value = '';
  }
};
