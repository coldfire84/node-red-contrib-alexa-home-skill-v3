/**
 * Whether a topic name matches an MQTT topic filter (`+` one level, `#` the
 * rest, MQTT 3.1.1 section 4.7).
 */
export function matchesFilter(filter: string, topic: string): boolean {
  const filterLevels = filter.split('/');
  const topicLevels = topic.split('/');
  for (const [index, level] of filterLevels.entries()) {
    if (level === '#') {
      return true;
    }
    const topicLevel = topicLevels[index];
    if (topicLevel === undefined || (level !== '+' && level !== topicLevel)) {
      return false;
    }
  }
  return filterLevels.length === topicLevels.length;
}
