// network-manager.js
import { updateUI, markFirstSyncComplete, resetSyncState } from "./ui-manager.js";

export const socket = io();

const PLAYER_ID_STORAGE_KEY = "four_sale_player_id";
const LAST_ROOM_STORAGE_KEY = "four_sale_last_room_id";

function getOrCreatePlayerId() {
    try {
        const saved = localStorage.getItem(PLAYER_ID_STORAGE_KEY);
        if (saved && typeof saved === "string" && saved.trim().length > 0) {
            return saved.trim();
        }
        const generated =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `pid-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
        localStorage.setItem(PLAYER_ID_STORAGE_KEY, generated);
        return generated;
    } catch (_) {
        return `pid-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
}

function saveLastRoomId(roomId) {
    try {
        if (roomId) {
            localStorage.setItem(LAST_ROOM_STORAGE_KEY, String(roomId));
        } else {
            localStorage.removeItem(LAST_ROOM_STORAGE_KEY);
        }
    } catch (_) {}
}

function getLastRoomId() {
    try {
        return localStorage.getItem(LAST_ROOM_STORAGE_KEY) || null;
    } catch (_) {
        return null;
    }
}

export let myId = getOrCreatePlayerId();
window.myId = myId;

export let currentRoomId = null;
export let isHost = false;
export let rawPlayerList = [];

let hasConnectedOnce = false;

// クライアント表示用の同期状態
export const game = {
    isGameStarted: false,
    isGameEndedStatus: false,
    players: [],
    turnIndex: 0,
    logMessages: [],
    phase: "BID",
    deck: [],
    market: [],
    highestBid: 0,
    initialCoins: 18,
    customTurns: 5,
    isGameEnded() {
        return Boolean(this.isGameEndedStatus);
    }
};

window.game = game;

function renderLogBox(messages) {
    const logBox = document.getElementById("log-box");
    if (!logBox) return;
    logBox.innerHTML = "";
    (messages || []).forEach((m) => {
        const p = document.createElement("p");
        p.style.margin = "3px 0";
        p.innerHTML = m;
        logBox.appendChild(p);
    });
    logBox.scrollTop = logBox.scrollHeight;
}

export function createRoom(myName, passphrase) {
    myId = getOrCreatePlayerId();
    window.myId = myId;
    socket.emit("create_room", {
        playerId: myId,
        name: myName || "ホスト",
        passphrase: String(passphrase || "").trim()
    });
}

export function joinRoomById(passphrase, myName) {
    myId = getOrCreatePlayerId();
    window.myId = myId;
    socket.emit("join_room", {
        playerId: myId,
        passphrase: String(passphrase || "").trim(),
        name: myName || "ゲスト"
    });
}

export function leaveRoom() {
    saveLastRoomId(null);
    socket.emit("leave_room", { playerId: myId });
}

export function sendPlayerAction(actionValue) {
    socket.emit("player_action", { playerId: myId, actionValue });
}

export function sendStartGame() {
    socket.emit("start_game", { playerId: myId });
}

export function sendNextRound() {
    socket.emit("next_round", { playerId: myId });
}

export function sendAbortGame() {
    socket.emit("abort_game", { playerId: myId });
}

export function sendUpdateSettings(settings) {
    socket.emit("update_settings", { playerId: myId, ...settings });
}

export function sendKickPlayer(targetId) {
    socket.emit("kick_player", { playerId: myId, targetId });
}

export function sendTransferHost(targetId) {
    socket.emit("transfer_host", { playerId: myId, targetId });
}

export function sendRequestSync() {
    socket.emit("request_sync", { playerId: myId, roomId: currentRoomId });
}

socket.on("connect", () => {
    myId = getOrCreatePlayerId();
    window.myId = myId;

    const currentDisplay = document.getElementById("current-display-id");
    if (currentDisplay) {
        currentDisplay.innerText = "接続済み";
    }

    const reconnectTargetRoom = hasConnectedOnce ? (currentRoomId || getLastRoomId()) : null;
    hasConnectedOnce = true;

    if (reconnectTargetRoom) {
        const nameInput = document.getElementById("name-input");
        const savedName = nameInput ? nameInput.value.trim() : "";
        socket.emit("rejoin_room", {
            playerId: myId,
            roomId: reconnectTargetRoom,
            name: savedName || undefined
        });
    }

    updateUI();
});

socket.on("room_joined", ({ roomId, playerId }) => {
    currentRoomId = roomId;
    if (playerId) {
        myId = playerId;
        window.myId = myId;
        try {
            localStorage.setItem(PLAYER_ID_STORAGE_KEY, playerId);
        } catch (_) {}
    }
    saveLastRoomId(roomId);

    const lobbyDisplay = document.getElementById("lobby-current-room-id");
    if (lobbyDisplay) lobbyDisplay.textContent = roomId;

    const joinBtn = document.getElementById("join-room-btn");
    if (joinBtn) joinBtn.disabled = false;

    markFirstSyncComplete();
    updateUI();
    socket.emit("request_sync", { playerId: myId, roomId: currentRoomId });
});

socket.on("room_state", (payload) => {
    if (!payload) return;

    currentRoomId = payload.roomId || currentRoomId;
    if (currentRoomId) {
        saveLastRoomId(currentRoomId);
    }
    rawPlayerList = Array.isArray(payload.rawPlayerList) ? payload.rawPlayerList : [];

    const me = rawPlayerList.find((p) => p.id === myId);
    isHost = Boolean(me && me.isHost);
    window.isHost = isHost;

    const gs = payload.gameState || {};
    game.isGameStarted = Boolean(gs.isGameStarted);
    game.isGameEndedStatus = Boolean(gs.isGameEndedStatus);
    game.deck = Array.isArray(gs.deck) ? [...gs.deck] : [];
    game.market = Array.isArray(gs.market) ? [...gs.market] : [];
    game.turnIndex = Number(gs.turnIndex || 0);
    game.highestBid = Number(gs.highestBid || 0);
    game.phase = String(gs.phase || "BID");
    game.initialCoins = Number(gs.initialCoins || 18);
    game.customTurns = Number(gs.customTurns || 5);
    game.logMessages = Array.isArray(gs.logMessages) ? [...gs.logMessages] : [];

    game.players.length = 0;
    if (Array.isArray(gs.players)) {
        gs.players.forEach((p) => game.players.push(p));
    }

    renderLogBox(game.logMessages);
    markFirstSyncComplete();
    updateUI();
});

socket.on("room_error", ({ message, clearSavedRoom } = {}) => {
    if (clearSavedRoom) {
        saveLastRoomId(null);
        currentRoomId = null;
    }
    const joinBtn = document.getElementById("join-room-btn");
    if (joinBtn) joinBtn.disabled = false;
    alert(message || "通信エラーが発生しました。");
    updateUI();
});

socket.on("left_room", () => {
    saveLastRoomId(null);
    currentRoomId = null;
    isHost = false;
    window.isHost = false;
    rawPlayerList = [];
    game.isGameStarted = false;
    game.isGameEndedStatus = false;
    game.players.length = 0;
    game.market = [];
    game.deck = [];
    game.highestBid = 0;
    game.turnIndex = 0;
    game.phase = "BID";

    const lobbyDisplay = document.getElementById("lobby-current-room-id");
    if (lobbyDisplay) lobbyDisplay.textContent = "----";

    resetSyncState();
    updateUI();
});

socket.on("disconnect", () => {
    const currentDisplay = document.getElementById("current-display-id");
    if (currentDisplay) {
        currentDisplay.innerText = "切断されました";
    }
});