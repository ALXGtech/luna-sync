// Pure helper for PC/NAS Gallery import status summary text.
function isCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const keys = ['cameraTotal', 'newCount', 'alreadySavedCount', 'removedCount', 'queuedCount', 'attentionCount'];
  if (keys.some((k) => !isCount(summary[k]))) return null;
  const total =
    summary.newCount +
    summary.alreadySavedCount +
    summary.removedCount +
    summary.queuedCount +
    summary.attentionCount;
  return total === summary.cameraTotal ? summary : null;
}

function pluralFileVerb(count) {
  return count === 1 ? 'file is' : 'files are';
}

export function formatImportSummary({ newNames = [], restoreNames = [], summary, cameraTotalFallback } = {}) {
  const newCount = Array.isArray(newNames) ? newNames.length : 0;
  const restoreCount = Array.isArray(restoreNames) ? restoreNames.length : 0;
  const s = validSummary(summary);
  const fallbackTotal = isCount(cameraTotalFallback) ? cameraTotalFallback : 0;

  if (newCount === 0) {
    if (s) {
      const { cameraTotal, alreadySavedCount, removedCount, queuedCount, attentionCount } = s;
      if (cameraTotal === 0) {
        return { tone: 'synced', text: 'No files on camera.' };
      }
      if (alreadySavedCount === cameraTotal && removedCount === 0 && queuedCount === 0 && attentionCount === 0) {
        return {
          tone: 'synced',
          text: `All ${cameraTotal} camera ${pluralFileVerb(cameraTotal)} already saved here. No new files.`,
        };
      }
      const parts = [
        alreadySavedCount && `${alreadySavedCount} already saved`,
        removedCount && `${removedCount} deleted earlier`,
        queuedCount && `${queuedCount} in Downloads`,
        attentionCount && `${attentionCount} needing review`,
      ].filter(Boolean);
      return {
        tone: 'synced',
        text: parts.length
          ? `${cameraTotal} on camera (${parts.join(', ')}) - no new files.`
          : `${cameraTotal} on camera - no new files.`,
      };
    }
    if (fallbackTotal > 0 && restoreCount === 0) {
      return {
        tone: 'synced',
        text: `${fallbackTotal} on camera - no new files.`,
      };
    }
    if (fallbackTotal > 0 && restoreCount <= fallbackTotal) {
      return {
        tone: 'synced',
        text: `${fallbackTotal} on camera (${restoreCount} deleted earlier) - no new files.`,
      };
    }
    return { tone: 'synced', text: 'No new files on camera.' };
  }

  if (s && s.cameraTotal > 0) {
    const parts = [
      `${newCount} new`,
      s.alreadySavedCount && `${s.alreadySavedCount} already saved`,
      s.removedCount && `${s.removedCount} deleted earlier`,
      s.queuedCount && `${s.queuedCount} in Downloads`,
      s.attentionCount && `${s.attentionCount} needing review`,
    ].filter(Boolean);
    return { tone: 'ready', text: `${s.cameraTotal} on camera: ${parts.join(', ')}.` };
  }
  return {
    tone: 'ready',
    text: `${newCount} new ${newCount === 1 ? 'file' : 'files'} ready to download.`,
  };
}
