/**
 * Pure real-player Quick Matchmaking queue.
 * Never creates bots or simulated players.
 */
export class Matchmaker {
    queues = {
        2: [],
        3: [],
        4: [],
    };
    enqueue(entry) {
        this.removePlayer(entry.playerId);
        const list = this.queues[entry.targetPlayers];
        list.push(entry);
        if (list.length >= entry.targetPlayers) {
            const matched = list.splice(0, entry.targetPlayers);
            return { queued: [...list], matched };
        }
        return { queued: [...list], matched: null };
    }
    removePlayer(playerId) {
        const affected = [];
        for (const size of [2, 3, 4]) {
            const before = this.queues[size].length;
            this.queues[size] = this.queues[size].filter((e) => e.playerId !== playerId);
            if (this.queues[size].length !== before) {
                affected.push(size);
            }
        }
        return affected;
    }
    getQueueSize(size) {
        return this.queues[size].length;
    }
    getTotalQueued() {
        return this.queues[2].length + this.queues[3].length + this.queues[4].length;
    }
    findPlayerQueue(playerId) {
        for (const size of [2, 3, 4]) {
            if (this.queues[size].some((e) => e.playerId === playerId)) {
                return size;
            }
        }
        return null;
    }
}
//# sourceMappingURL=matchmaker.js.map