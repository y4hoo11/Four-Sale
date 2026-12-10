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

// roomId -> { id, players, game, socketToPlayerId }
const rooms = new Map();

function generateRoomId() {
    let id = "";
    do {
        id = String(Math.floor(10000000 + Math.random() * 90000000));
    } while (rooms.has(id));
    return id;
}

function getUniqueName(players, baseName) {
    const clean = (baseName || "").trim() || "プレイヤー";
    let candidate = clean;
    let counter = 1;
    while (players.some((p) => !p.disconnected && p.name === candidate)) {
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
        room.game.log(`👑 ${nextHost.name} が新しいホストになりました。`);
    }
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

function removePlayerFromRoom(room, playerId, emitLeftEvent = true) {
    if (!room) return;
    const idx = room.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;

    const player = room.players[idx];
    const oldSocketId = player.socketId;
    if (oldSocketId) {
        room.socketToPlayerId.delete(oldSocketId);
        const sock = io.sockets.sockets.get(oldSocketId);
        if (sock) {
            sock.leave(room.id);
            if (emitLeftEvent) {
                sock.emit("left_room");
            }
        }
    }

    if (!room.game.isGameStarted) {
        room.players.splice(idx, 1);
        room.game.log(`🚪 ${player.name} が退室しました。`);
    } else {
        player.disconnected = true;
        player.socketId = null;
        room.game.log(`🚪 ${player.name} が退室（接続切れ）しました。`);

        const gp = room.game.players.find((p) => p.id === playerId);
        if (gp) {
            gp.alive = false;
            gp.hand = [];
        }
    }

    const activeCount = room.players.filter((p) => !p.disconnected).length;
    if (activeCount === 0) {
        rooms.delete(room.id);
        return;
    }

    assignNextHostIfNeeded(room);
    broadcastRoomState(room);
}

io.on("connection", (socket) => {
    let currentRoomId = null;
    let currentPlayerId = null;

    socket.on("create_room", ({ name } = {}) => {
        if (currentRoomId && rooms.has(currentRoomId)) {
            const prevRoom = rooms.get(currentRoomId);
            removePlayerFromRoom(prevRoom, currentPlayerId, false);
        }

        const roomId = generateRoomId();
        const playerId = socket.id;
        const playerName = getUniqueName([], name || "ホスト");
        const gameEngine = new RoomGameEngine();

        const room = {
            id: roomId,
            players: [
                {
                    id: playerId,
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
            socketToPlayerId: new Map([[socket.id, playerId]])
        };

        rooms.set(roomId, room);
        currentRoomId = roomId;
        currentPlayerId = playerId;
        socket.join(roomId);

        gameEngine.log("🏠 <b>部屋を作成しました！</b>");
        gameEngine.log(`部屋ID: <b>${roomId}</b> を一緒に遊ぶ人に共有してください。`);

        socket.emit("room_joined", { roomId, playerId });
        broadcastRoomState(room);
    });

    socket.on("join_room", ({ roomId, name } = {}) => {
        const cleanRoomId = String(roomId || "").trim();
        const room = rooms.get(cleanRoomId);

        if (!room) {
            socket.emit("room_error", { message: "指定された部屋が見つかりませんでした。" });
            return;
        }

        if (currentRoomId && currentRoomId !== cleanRoomId && rooms.has(currentRoomId)) {
            removePlayerFromRoom(rooms.get(currentRoomId), currentPlayerId, false);
        }

        const playerId = socket.id;
        const playerName = getUniqueName(room.players, name || "ゲスト");
        const isSpectator = Boolean(room.game.isGameStarted);

        room.players.push({
            id: playerId,
            socketId: socket.id,
            name: playerName,
            spectator: isSpectator,
            score: 0,
            wins: 0,
            isHost: false,
            disconnected: false
        });

        room.socketToPlayerId.set(socket.id, playerId);
        currentRoomId = cleanRoomId;
        currentPlayerId = playerId;
        socket.join(cleanRoomId);

        room.game.log(
            isSpectator
                ? `👀 ${playerName} が観戦として入室しました。`
                : `👥 ${playerName} が入室しました。`
        );

        socket.emit("room_joined", { roomId: cleanRoomId, playerId });
        broadcastRoomState(room);
    });

    socket.on("leave_room", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) {
            socket.emit("left_room");
            return;
        }
        const room = rooms.get(currentRoomId);
        const pid = currentPlayerId;
        currentRoomId = null;
        currentPlayerId = null;
        removePlayerFromRoom(room, pid, true);
    });

    socket.on("update_settings", ({ initialCoins, customTurns } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actor = room.players.find((p) => p.id === currentPlayerId);
        if (!actor || !actor.isHost) return;

        if (initialCoins !== undefined) {
            room.game.initialCoins = Math.min(30, Math.max(5, parseInt(initialCoins, 10) || 18));
        }
        if (customTurns !== undefined) {
            room.game.customTurns = Math.min(15, Math.max(2, parseInt(customTurns, 10) || 5));
        }
        broadcastRoomState(room);
    });

    socket.on("start_game", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actor = room.players.find((p) => p.id === currentPlayerId);
        if (!actor || !actor.isHost) return;

        const result = room.game.initRound(room.players);
        if (!result.ok) {
            socket.emit("room_error", { message: result.message });
            return;
        }
        broadcastRoomState(room);
    });

    socket.on("next_round", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actor = room.players.find((p) => p.id === currentPlayerId);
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

    socket.on("abort_game", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actor = room.players.find((p) => p.id === currentPlayerId);
        if (!actor || !actor.isHost) return;

        room.game.abortGame();
        broadcastRoomState(room);
    });

    socket.on("player_action", ({ actionValue } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const accepted = room.game.playCard(currentPlayerId, actionValue);
        if (accepted) {
            broadcastRoomState(room);
        }
    });

    socket.on("kick_player", ({ targetId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actor = room.players.find((p) => p.id === currentPlayerId);
        if (!actor || !actor.isHost || targetId === currentPlayerId) return;

        const target = room.players.find((p) => p.id === targetId);
        if (target) {
            room.game.log(`👢 ${target.name} がキックされました。`);
        }
        removePlayerFromRoom(room, targetId, true);
    });

    socket.on("transfer_host", ({ targetId } = {}) => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const actor = room.players.find((p) => p.id === currentPlayerId);
        if (!actor || !actor.isHost || targetId === currentPlayerId) return;

        const target = room.players.find((p) => p.id === targetId && !p.disconnected);
        if (!target) return;

        room.players.forEach((p) => {
            p.isHost = p.id === targetId;
        });
        room.game.log(`👑 ホスト権限が ${target.name} に移行されました。`);
        broadcastRoomState(room);
    });

    socket.on("request_sync", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        socket.emit("room_state", buildPayloadForPlayer(room, currentPlayerId));
    });

    socket.on("disconnect", () => {
        if (!currentRoomId || !rooms.has(currentRoomId)) return;
        const room = rooms.get(currentRoomId);
        const pid = currentPlayerId;
        currentRoomId = null;
        currentPlayerId = null;
        removePlayerFromRoom(room, pid, false);
    });
});

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});