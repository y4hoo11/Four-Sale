// server.js
const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { RoomGameEngine } = require("./room-game-engine");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname)));

// roomId（＝合言葉） -> { id, passphrase, players, game, socketToPlayerId, cleanupTimer }
const rooms = new Map();

function normalizePassphrase(raw) {
    return String(raw || "").trim();
}

function getUniqueName(players, baseName, ignorePlayerId = null) {
    const clean = (baseName || "").trim() || "プレイヤー";
    let candidate = clean;
    let counter = 1;
    while (
        players.some(
            (p) => p.id !== ignorePlayerId && !p.disconnected && p.name === candidate
        )
    ) {
        candidate = `${clean}(${counter})`;
        counter += 1;
    }
    return candidate;
}

function assignNextHostIfNeeded(room) {
    const currentHost = room.players.find((p) => p.isHost && !p.disconnected);
    if (currentHost) return;

    room.players.forEach((p) => {
        p.isHost = false;
    });
    const nextHost = room.players.find((p) => !p.disconnected);
    if (nextHost) {
        nextHost.isHost = true;
        room.game.log(`👑 ホストが退出したため、<b>${nextHost.name}</b> が新しいホストになりました。`);
    }
}

function scheduleEmptyRoomCleanup(room) {
    if (room.cleanupTimer) {
        clearTimeout(room.cleanupTimer);
        room.cleanupTimer = null;
    }
    const activeCount = room.players.filter((p) => !p.disconnected).length;
    if (activeCount > 0) return;

    room.cleanupTimer = setTimeout(() => {
        const stillActive = room.players.filter((p) => !p.disconnected).length;
        if (stillActive === 0) {
            rooms.delete(room.id);
        }
    }, 5 * 60 * 1000);
}

function buildPayloadForPlayer(room, targetPlayerId) {
    const g = room.game;
    const safePlayers = g.players.map((p) => {
        const hand = Array.isArray(p.hand) ? p.hand : [];
        return {
            id: p.id,
            name: p.name,
            alive: Boolean(p.alive),
            protected: Boolean(p.protected),
            history: Array.isArray(p.history) ? [...p.history] : [],
            spectator: Boolean(p.spectator),
            score: Number(p.score || 0),
            coins: Number(p.coins ?? g.initialCoins ?? 18),
            bid: Number(p.bid || 0),
            hasPassed: Boolean(p.hasPassed),
            hand: p.id === targetPlayerId ? [...hand] : hand.map(() => 0)
        };
    });

    return {
        roomId: room.id,
        rawPlayerList: room.players.map((p) => ({
            id: p.id,
            name: p.name,
            spectator: Boolean(p.spectator),
            score: Number(p.score || 0),
            wins: Number(p.wins || 0),
            isHost: Boolean(p.isHost),
            disconnected: Boolean(p.disconnected)
        })),
        gameState: {
            isGameStarted: Boolean(g.isGameStarted),
            isGameEndedStatus: Boolean(g.isGameEndedStatus),
            deck: Array.isArray(g.deck) ? [...g.deck] : [],
            market: Array.isArray(g.market) ? [...g.market] : [],
            turnIndex: Number(g.turnIndex || 0),
            highestBid: Number(g.highestBid || 0),
            phase: String(g.phase || "BID"),
            initialCoins: Number(g.initialCoins || 18),
            customTurns: Number(g.customTurns || 5),
            logMessages: Array.isArray(g.logMessages) ? [...g.logMessages] : [],
            players: safePlayers
        }
    };
}

function broadcastRoomState(room) {
    if (!room) return;
    room.players.forEach((player) => {
        if (!player.disconnected && player.socketId) {
            io.to(player.socketId).emit("room_state", buildPayloadForPlayer(room, player.id));
        }
    });
}

function attachPlayerToRoom(room, socket, playerId, preferredName, isRejoin = false) {
    if (room.cleanupTimer) {
        clearTimeout(room.cleanupTimer);
        room.cleanupTimer = null;
    }

    const existing = room.players.find((p) => p.id === playerId);
    if (existing) {
        if (existing.socketId && existing.socketId !== socket.id) {
            room.socketToPlayerId.delete(existing.socketId);
        }
        const wasDisconnected = Boolean(existing.disconnected);
        existing.socketId = socket.id;
        existing.disconnected = false;

        if (preferredName && preferredName.trim() && !room.game.isGameStarted) {
            existing.name = getUniqueName(room.players, preferredName, existing.id);
        }

        const gp = room.game.players.find((p) => p.id === playerId);
        if (gp) {
            gp.alive = true;
            gp.name = existing.name;
        }

        room.socketToPlayerId.set(socket.id, existing.id);
        socket.join(room.id);

        if (wasDisconnected) {
            room.game.log(`🔄 ${existing.name} が再接続しました。`);
        }

        assignNextHostIfNeeded(room);
        socket.emit("room_joined", { roomId: room.id, playerId: existing.id });
        broadcastRoomState(room);
        return true;
    }

    if (isRejoin) {
        return false;
    }

    const playerName = getUniqueName(room.players, preferredName || "ゲスト", playerId);
    const isSpectator = Boolean(room.game.isGameStarted);
    const hasActiveHost = room.players.some((p) => p.isHost && !p.disconnected);

    room.players.push({
        id: playerId,
        socketId: socket.id,
        name: playerName,
        spectator: isSpectator,
        score: 0,
        wins: 0,
        isHost: !hasActiveHost,
        disconnected: false
    });

    room.socketToPlayerId.set(socket.id, playerId);
    socket.join(room.id);

    room.game.log(
        isSpectator
            ? `👀 ${playerName} が観戦として入室しました。`
            : `👥 ${playerName} が入室しました。`
    );

    socket.emit("room_joined", { roomId: room.id, playerId });
    broadcastRoomState(room);
    return true;
}

function leavePlayerExplicitly(room, playerId, emitLeftEvent = true) {
    if (!room || !playerId) return;
    const idx = room.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;

    const player = room.players[idx];
    if (player.socketId) {
        room.socketToPlayerId.delete(player.socketId);
        const sock = io.sockets.sockets.get(player.socketId);
        if (sock) {
            sock.leave(room.id);
            if (emitLeftEvent) {
                sock.emit("left_room");
            }
        }
    }

    room.players.splice(idx, 1);
    room.game.log(`🚪 ${player.name} が部屋を離脱しました。`);
    room.game.onPlayerDisconnected(playerId);

    const gpIdx = room.game.players.findIndex((p) => p.id === playerId);
    if (gpIdx !== -1 && !room.game.isGameStarted) {
        room.game.players.splice(gpIdx, 1);
    }

    if (room.players.length === 0) {
        if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
        rooms.delete(room.id);
        return;
    }

    assignNextHostIfNeeded(room);
    broadcastRoomState(room);
}

function markPlayerTemporarilyDisconnected(room, playerId, socketId) {
    if (!room || !playerId) return;
    const player = room.players.find((p) => p.id === playerId);
    if (!player) return;

    if (player.socketId && socketId && player.socketId !== socketId) {
        room.socketToPlayerId.delete(socketId);
        return;
    }

    if (socketId) {
        room.socketToPlayerId.delete(socketId);
    }
    player.socketId = null;
    player.disconnected = true;
    room.game.log(`🔌 ${player.name} の通信が一時切断されました（復帰待機中）。`);
    room.game.onPlayerDisconnected(playerId);

    assignNextHostIfNeeded(room);
    broadcastRoomState(room);
    scheduleEmptyRoomCleanup(room);
}

io.on("connection", (socket) => {
    let currentRoomId = null;
    let currentPlayerId = null;

    socket.on("create_room", ({ playerId, name, passphrase } = {}) => {
        const cleanPassphrase = normalizePassphrase(passphrase);
        if (!cleanPassphrase) {
            socket.emit("room_error", { message: "作成する部屋の合言葉を入力してください。" });
            return;
        }

        if (rooms.has(cleanPassphrase)) {
            socket.emit("room_error", {
                message: "その合言葉の部屋はすでに存在します。別の合言葉にするか、「合言葉の部屋に入る」から参加してください。"
            });
            return;
        }

        const resolvedPlayerId = String(playerId || socket.id);

        if (currentRoomId && rooms.has(currentRoomId)) {
            markPlayerTemporarilyDisconnected(rooms.get(currentRoomId), currentPlayerId, socket.id);
        }

        const playerName = getUniqueName([], name || "ホスト", resolvedPlayerId);
        const gameEngine = new RoomGameEngine();

        const room = {
            id: cleanPassphrase,
            passphrase: cleanPassphrase,
            players: [
                {
                    id: resolvedPlayerId,
                    socketId: socket.id,
                    name: playerName,
                    spectator: false,
                    score: 0,
                    wins: 0,
                    isHost: true,
                    disconnected: false
                }
            ],
            game: gameEngine,
            socketToPlayerId: new Map([[socket.id, resolvedPlayerId]]),
            cleanupTimer: null
        };

        rooms.set(cleanPassphrase, room);
        currentRoomId = cleanPassphrase;
        currentPlayerId = resolvedPlayerId;
        socket.join(cleanPassphrase);

        gameEngine.log("🏠 <b>部屋を作成しました！</b>");
        gameEngine.log(`合言葉: <b>${cleanPassphrase}</b> を一緒に遊ぶ人に共有してください。`);

        socket.emit("room_joined", { roomId: cleanPassphrase, playerId: resolvedPlayerId });
        broadcastRoomState(room);
    });

    socket.on("join_room", ({ playerId, passphrase, roomId, name } = {}) => {
        const cleanPassphrase = normalizePassphrase(passphrase || roomId);
        const room = rooms.get(cleanPassphrase);

        if (!room) {
            socket.emit("room_error", { message: "その合言葉の部屋は見つかりませんでした。" });
            return;
        }

        const resolvedPlayerId = String(playerId || socket.id);

        if (currentRoomId && currentRoomId !== cleanPassphrase && rooms.has(currentRoomId)) {
            markPlayerTemporarilyDisconnected(rooms.get(currentRoomId), currentPlayerId, socket.id);
        }

        currentRoomId = cleanPassphrase;
        currentPlayerId = resolvedPlayerId;
        attachPlayerToRoom(room, socket, resolvedPlayerId, name, false);
    });

    socket.on("rejoin_room", ({ playerId, roomId, name } = {}) => {
        const cleanRoomId = normalizePassphrase(roomId);
        const resolvedPlayerId = String(playerId || "").trim();
        const room = rooms.get(cleanRoomId);

        if (!room || !resolvedPlayerId) {
            socket.emit("room_error", {
                message: "以前の部屋は終了したか見つかりませんでした。",
                clearSavedRoom: true
            });
            return;
        }

        const ok = attachPlayerToRoom(room, socket, resolvedPlayerId, name, true);
        if (!ok) {
            socket.emit("room_error", {
                message: "復帰対象のデータが見つかりませんでした。",
                clearSavedRoom: true
            });
            return;
        }

        currentRoomId = cleanRoomId;
        currentPlayerId = resolvedPlayerId;
    });

    socket.on("leave_room", ({ playerId } = {}) => {
        const targetId = String(playerId || currentPlayerId || "");
        if (!currentRoomId || !rooms.has(currentRoomId)) {
            socket.emit("left_room");
            return;
        }
        const room = rooms.get(currentRoomId);
        currentRoomId = null;
        currentPlayerId = null;
        leavePlayerExplicitly(room, targetId, true);
    });

    socket.on("update_settings", ({ playerId, initialCoins, customTurns } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const actor = room.players.find((p) => p.id === actorId);
        if (!actor || !actor.isHost) return;

        if (initialCoins !== undefined) {
            room.game.initialCoins = Math.min(30, Math.max(5, parseInt(initialCoins, 10) || 18));
        }
        if (customTurns !== undefined) {
            room.game.customTurns = Math.min(15, Math.max(2, parseInt(customTurns, 10) || 5));
        }
        broadcastRoomState(room);
    });

    socket.on("start_game", ({ playerId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const actor = room.players.find((p) => p.id === actorId);
        if (!actor || !actor.isHost) return;

        const result = room.game.initRound(room.players);
        if (!result.ok) {
            socket.emit("room_error", { message: result.message });
            return;
        }
        broadcastRoomState(room);
    });

    socket.on("next_round", ({ playerId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const actor = room.players.find((p) => p.id === actorId);
        if (!actor || !actor.isHost) return;

        if (room.game.lastRoundWinnerId) {
            const winner = room.players.find((p) => p.id === room.game.lastRoundWinnerId);
            if (winner) {
                winner.wins = Number(winner.wins || 0) + 1;
            }
        }

        const result = room.game.initRound(room.players);
        if (!result.ok) {
            socket.emit("room_error", { message: result.message });
            return;
        }
        broadcastRoomState(room);
    });

    socket.on("abort_game", ({ playerId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const actor = room.players.find((p) => p.id === actorId);
        if (!actor || !actor.isHost) return;

        room.game.abortGame();
        broadcastRoomState(room);
    });

    socket.on("player_action", ({ playerId, actionValue } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const accepted = room.game.playCard(actorId, actionValue);
        if (accepted) {
            broadcastRoomState(room);
        }
    });

    socket.on("kick_player", ({ playerId, targetId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const actor = room.players.find((p) => p.id === actorId);
        if (!actor || !actor.isHost || !targetId || targetId === actorId) return;

        const target = room.players.find((p) => p.id === targetId);
        if (target) {
            room.game.log(`👢 ${target.name} がキックされました。`);
        }
        leavePlayerExplicitly(room, targetId, true);
    });

    socket.on("transfer_host", ({ playerId, targetId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actorId = String(playerId || currentPlayerId || "");
        const actor = room.players.find((p) => p.id === actorId);
        if (!actor || !actor.isHost || !targetId || targetId === actorId) return;

        const target = room.players.find((p) => p.id === targetId && !p.disconnected);
        if (!target) return;

        room.players.forEach((p) => {
            p.isHost = p.id === targetId;
        });
        room.game.log(`👑 ホスト権限が ${target.name} に移行されました。`);
        broadcastRoomState(room);
    });

    socket.on("request_sync", ({ playerId, roomId } = {}) => {
        const targetRoomId = normalizePassphrase(roomId || currentRoomId);
        const targetPlayerId = String(playerId || currentPlayerId || "");
        if (!targetRoomId || !rooms.has(targetRoomId)) return;
        const room = rooms.get(targetRoomId);
        socket.emit("room_state", buildPayloadForPlayer(room, targetPlayerId));
    });

    socket.on("disconnect", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const pid = currentPlayerId;
        currentRoomId = null;
        currentPlayerId = null;
        markPlayerTemporarilyDisconnected(room, pid, socket.id);
    });
});

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});