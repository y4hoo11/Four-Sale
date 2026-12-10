// network-manager.js
import { updateUI } from "./ui-manager.js";

export const socket = io();

export let myId = null;
export let currentRoomId = null;
export let isHost = false;
export let rawPlayerList = [];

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

export function createRoom(myName) {
    socket.emit("create_room", { name: myName || "ホスト" });
}

export function joinRoomById(roomId, myName) {
    socket.emit("join_room", {
        roomId: String(roomId || "").trim(),
        name: myName || "ゲスト"
    });
}

export function leaveRoom() {
    socket.emit("leave_room");
}

export function sendPlayerAction(actionValue) {
    socket.emit("player_action", { actionValue });
}

export function sendStartGame() {
    socket.emit("start_game");
}

export function sendNextRound() {
    socket.emit("next_round");
}

export function sendAbortGame() {
    socket.emit("abort_game");
}

export function sendUpdateSettings(settings) {
    socket.emit("update_settings", settings);
}

export function sendKickPlayer(targetId) {
    socket.emit("kick_player", { targetId });
}

export function sendTransferHost(targetId) {
    socket.emit("transfer_host", { targetId });
}

export function sendRequestSync() {
    socket.emit("request_sync");
}

socket.on("connect", () => {
    myId = socket.id;
    window.myId = myId;

    const currentDisplay = document.getElementById("current-display-id");
    const parentDisplay = document.getElementById("my-peer-id");
    if (currentDisplay) {
        currentDisplay.innerText = `接続中 (${socket.id.slice(0, 8)}) - クリックでコピー`;
        if (parentDisplay) {
            parentDisplay.onclick = () => {
                navigator.clipboard.writeText(socket.id).catch((err) => console.error(err));
            };
        }
    }
    updateUI();
});

socket.on("room_joined", ({ roomId, playerId }) => {
    currentRoomId = roomId;
    myId = playerId;
    window.myId = myId;

    const lobbyDisplay = document.getElementById("lobby-current-room-id");
    if (lobbyDisplay) lobbyDisplay.textContent = roomId;

    const joinBtn = document.getElementById("join-room-btn");
    if (joinBtn) joinBtn.disabled = false;

    import("./ui-manager.js").then((mod) => {
        mod.markFirstSyncComplete();
        updateUI();
    });
});

socket.on("room_state", (payload) => {
    if (!payload) return;

    currentRoomId = payload.roomId || currentRoomId;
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

    import("./ui-manager.js").then((mod) => {
        mod.markFirstSyncComplete();
        mod.updateUI();
    });
});

socket.on("room_error", ({ message } = {}) => {
    const joinBtn = document.getElementById("join-room-btn");
    if (joinBtn) joinBtn.disabled = false;
    alert(message || "通信エラーが発生しました。");
});

socket.on("left_room", () => {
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
    if (lobbyDisplay) lobbyDisplay.textContent = "---- ----";

    import("./ui-manager.js").then((mod) => {
        mod.resetSyncState();
        mod.updateUI();
    });
});

socket.on("disconnect", () => {
    const currentDisplay = document.getElementById("current-display-id");
    if (currentDisplay) {
        currentDisplay.innerText = "切断されました（再接続中...）";
    }
});