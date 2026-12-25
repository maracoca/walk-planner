import * as SecureStore from 'expo-secure-store';
import * as api from '../api/client';
import { AnswerQueue } from './answerQueue';
import type { OsmSession } from './session';

const queues = new Map<string, AnswerQueue>();

/** The unsent answers of this login. Each OSM server and user has its own, so answers never go out in another name. */
export function unsentAnswers(session: OsmSession): AnswerQueue {
  // Storage keys allow only letters, digits, ".", "-" and "_"; user names allow anything.
  const owner = Array.from(`${session.server} ${session.user}`, (c) => c.codePointAt(0)!.toString(36)).join('-');
  let queue = queues.get(owner);
  if (!queue) {
    const key = `osm-unsent.${owner}`;
    queue = new AnswerQueue(
      {
        read: () => SecureStore.getItemAsync(key),
        write: (value) => (value === null ? SecureStore.deleteItemAsync(key) : SecureStore.setItemAsync(key, value)),
      },
      api.osmAnswers,
    );
    queues.set(owner, queue);
  }
  return queue;
}
