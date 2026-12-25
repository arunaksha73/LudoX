export interface QueueEntry {
  playerId: string;
  socketId: string;
  name: string;
  avatar: string;
  targetPlayers: 2 | 3 | 4;
  joinedAt: number;
}

/**
 * Pure real-player Quick Matchmaking queue.
 * Never creates bots or simulated players.
 */
export class Matchmaker {
  private queues: Record<2 | 3 | 4, QueueEntry[]> = {
    2: [],
    3: [],
    4: [],
  };

  public enqueue(entry: QueueEntry): { queued: QueueEntry[]; matched: QueueEntry[] | null } {
    this.removePlayer(entry.playerId);
    const list = this.queues[entry.targetPlayers];
    list.push(entry);

    if (list.length >= entry.targetPlayers) {
      const matched = list.splice(0, entry.targetPlayers);
      return { queued: [...list], matched };
    }
    return { queued: [...list], matched: null };
  }

  public removePlayer(playerId: string): Array<2 | 3 | 4> {
    const affected: Array<2 | 3 | 4> = [];
    for (const size of [2, 3, 4] as const) {
      const before = this.queues[size].length;
      this.queues[size] = this.queues[size].filter((e) => e.playerId !== playerId);
      if (this.queues[size].length !== before) {
        affected.push(size);
      }
    }
    return affected;
  }

  public getQueueSize(size: 2 | 3 | 4): number {
    return this.queues[size].length;
  }

  public getTotalQueued(): number {
    return this.queues[2].length + this.queues[3].length + this.queues[4].length;
  }

  public findPlayerQueue(playerId: string): 2 | 3 | 4 | null {
    for (const size of [2, 3, 4] as const) {
      if (this.queues[size].some((e) => e.playerId === playerId)) {
        return size;
      }
    }
    return null;
  }
}
