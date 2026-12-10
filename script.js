// script.js
import { updateUI } from "./ui-manager.js";
import {
    createRoom,
    joinRoomById,
    leaveRoom,
    sendStartGame,
    sendNextRound,
    sendAbortGame
} from "./network-manager.js";

document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("be-host-btn")?.addEventListener("click", handleCreateRoom);
    document.getElementById("join-room-btn")?.addEventListener("click", handleJoinRoom);

    const handleLeave = () => {
        if (!confirm("本当に部屋を離脱しますか？")) return;
        leaveRoom();
    };

    document.getElementById("lobby-leave-btn")?.addEventListener("click", handleLeave);
    document.getElementById("leave-room-btn")?.addEventListener("click", handleLeave);
    document.getElementById("start-game-btn")?.addEventListener("click", sendStartGame);
    document.getElementById("next-round-btn")?.addEventListener("click", sendNextRound);
    document.getElementById("host-abort-btn")?.addEventListener("click", () => {
        if (!confirm("本当にゲームを強制終了して待機ロビーに戻りますか？\n現在の進行状況はリセットされます。")) return;
        sendAbortGame();
    });

    const showOwnedCardsCheckbox = document.getElementById("setting-show-owned-cards");
    const ownedCardsPanel = document.getElementById("owned-cards-panel");
    if (showOwnedCardsCheckbox && ownedCardsPanel) {
        ownedCardsPanel.style.display = showOwnedCardsCheckbox.checked ? "block" : "none";
        showOwnedCardsCheckbox.addEventListener("change", () => {
            ownedCardsPanel.style.display = showOwnedCardsCheckbox.checked ? "block" : "none";
        });
    }

    updateUI();
});

function handleCreateRoom() {
    const nameInput = document.getElementById("name-input");
    const passphraseInput = document.getElementById("create-passphrase-input");

    const myName = nameInput ? nameInput.value.trim() : "ホスト";
    const passphrase = passphraseInput ? passphraseInput.value.trim() : "";

    if (!passphrase) {
        alert("作成する部屋の合言葉を入力してください。");
        passphraseInput?.focus();
        return;
    }

    createRoom(myName, passphrase);
}

function handleJoinRoom() {
    const roomIdInput = document.getElementById("room-id-input");
    const targetPassphrase = roomIdInput ? roomIdInput.value.trim() : "";

    if (!targetPassphrase) {
        alert("入室する部屋の合言葉を入力してください。");
        roomIdInput?.focus();
        return;
    }

    const nameInput = document.getElementById("name-input");
    const myName = nameInput ? nameInput.value.trim() : "ゲスト";

    const joinBtn = document.getElementById("join-room-btn");
    if (joinBtn) joinBtn.disabled = true;

    joinRoomById(targetPassphrase, myName);
}