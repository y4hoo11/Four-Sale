// ui-manager.js
import {
    game,
    isHost,
    rawPlayerList,
    currentRoomId,
    sendPlayerAction,
    sendKickPlayer,
    sendTransferHost,
    sendUpdateSettings,
    sendRequestSync
} from "./network-manager.js";

let currentSelectedCoins = 0;
let isFirstSyncReceived = false;
let prevSellAllSubmitted = false;
let prevMarketSignature = "";
let prevPlayerSnapshot = new Map();
let sellRevealTimer = null;
let sellCardsRevealed = false;

// スライド完了まで「獲得済み」欄への描画を保留するカード（playerId -> [val, ...]）
const pendingOwnedByPlayer = new Map();

export function markFirstSyncComplete() {
    isFirstSyncReceived = true;
}

export function resetSyncState() {
    isFirstSyncReceived = false;
    currentSelectedCoins = 0;
    prevSellAllSubmitted = false;
    prevMarketSignature = "";
    prevPlayerSnapshot = new Map();
    sellCardsRevealed = false;
    pendingOwnedByPlayer.clear();
    if (sellRevealTimer) {
        clearTimeout(sellRevealTimer);
        sellRevealTimer = null;
    }
}

function addPendingOwned(playerId, cardVal) {
    const list = pendingOwnedByPlayer.get(playerId) || [];
    list.push(cardVal);
    pendingOwnedByPlayer.set(playerId, list);
}

function consumeOnePendingOwned(playerId, cardVal) {
    const list = pendingOwnedByPlayer.get(playerId);
    if (!list || list.length === 0) return;
    const idx = list.indexOf(cardVal);
    if (idx !== -1) {
        list.splice(idx, 1);
    } else {
        list.shift();
    }
    if (list.length === 0) {
        pendingOwnedByPlayer.delete(playerId);
    } else {
        pendingOwnedByPlayer.set(playerId, list);
    }
}

function getDisplayHistoryForPlayer(player) {
    const history = player && Array.isArray(player.history) ? [...player.history] : [];
    const pending = pendingOwnedByPlayer.get(player.id);
    if (!pending || pending.length === 0) {
        return history;
    }

    // 末尾側から、現在スライド中の保留分だけ除外して表示する
    const toExclude = [...pending];
    const result = [...history];
    for (let i = result.length - 1; i >= 0 && toExclude.length > 0; i--) {
        const idx = toExclude.indexOf(result[i]);
        if (idx !== -1) {
            toExclude.splice(idx, 1);
            result.splice(i, 1);
        }
    }
    return result;
}

function getCardEmoji(val) {
    if (val <= 5) return "🧻";
    if (val <= 10) return "⛺";
    if (val <= 15) return "🏠";
    if (val <= 20) return "🏢";
    if (val <= 25) return "🏰";
    return "🚀";
}

function getCardImagePath(val) {
    const num = String(val).padStart(2, "0");
    return `./image/Four Sale ${num}.png`;
}

function getCardFramePath() {
    return `./image/Four Sale 柄.png`;
}

function createPropertyCardInnerHTML(val) {
    return `
        <img src="${getCardImagePath(val)}" alt="物件 No.${val}" class="card-image"
            onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
        <div class="card-illustration-fallback" style="display:none;">${getCardEmoji(val)}</div>
        <img src="${getCardFramePath()}" alt="" class="card-frame">
        <div class="card-num card-num-top-left">${val}</div>
        <div class="card-num card-num-top-right">${val}</div>
        <div class="card-num card-num-bottom-left">${val}</div>
        <div class="card-num card-num-bottom-right">${val}</div>
    `;
}

function createCheckCardInnerHTML(val) {
    return `
        <div class="card-num card-num-top-left" style="color:#27ae60;">$${val}k</div>
        <div class="card-num card-num-top-right" style="color:#27ae60;">$${val}k</div>
        <div class="card-illustration">💵</div>
        <div class="card-num card-num-bottom-left" style="color:#27ae60;">$${val}k</div>
        <div class="card-num card-num-bottom-right" style="color:#27ae60;">$${val}k</div>
    `;
}

function createFaceDownCardElement(extraClass = "submitted-face-down") {
    const faceDown = document.createElement("div");
    faceDown.className = `deck-card ${extraClass}`;
    faceDown.innerHTML = `
        <div style="font-size:0.75rem; opacity:0.9;">🎴</div>
        <div class="card-illustration" style="font-size:1.6rem; margin:2px 0;">🎴</div>
        <div style="font-size:0.7rem; font-weight:bold;">裏向き</div>
    `;
    return faceDown;
}

function createFlippableCardElement({
    frontHTML,
    backHTML,
    startFlipped = true,
    flipDelayMs = 0,
    frontExtraStyle = "",
    backExtraStyle = "",
    clickable = false,
    onClick = null,
    extraWrapperClass = ""
}) {
    const wrapper = document.createElement("div");
    wrapper.className = `${clickable ? "card flip-card" : "game-card flip-card"} ${extraWrapperClass}`.trim();

    const inner = document.createElement("div");
    inner.className = "flip-card-inner";
    if (startFlipped) {
        inner.classList.add("is-flipped");
    }

    const front = document.createElement("div");
    front.className = "flip-card-face flip-card-front";
    if (frontExtraStyle) {
        front.setAttribute("style", frontExtraStyle);
    }
    front.innerHTML = frontHTML;

    const back = document.createElement("div");
    back.className = "flip-card-face flip-card-back";
    if (backExtraStyle) {
        back.setAttribute("style", backExtraStyle);
    }
    back.innerHTML = backHTML;

    inner.appendChild(back);
    inner.appendChild(front);
    wrapper.appendChild(inner);

    if (clickable && typeof onClick === "function") {
        wrapper.onclick = onClick;
    }

    if (startFlipped) {
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                setTimeout(() => {
                    inner.classList.remove("is-flipped");
                }, flipDelayMs);
            });
        });
    }

    return wrapper;
}

function createPropertyCardElement(
    val,
    { clickable = false, onClick = null, animateFlip = false, flipDelayMs = 0, extraWrapperClass = "" } = {}
) {
    if (animateFlip) {
        return createFlippableCardElement({
            frontHTML: createPropertyCardInnerHTML(val),
            backHTML: `
                <div style="font-size:0.75rem; opacity:0.9;">🎴</div>
                <div class="card-illustration" style="font-size: 1.6rem; margin: 2px 0;">🎴</div>
                <div style="font-size: 0.7rem; font-weight: bold;">OPEN</div>
            `,
            startFlipped: true,
            flipDelayMs,
            clickable,
            onClick,
            extraWrapperClass
        });
    }

    const card = document.createElement("div");
    card.className = `${clickable ? "card" : "game-card"} ${extraWrapperClass}`.trim();
    card.innerHTML = createPropertyCardInnerHTML(val);
    if (clickable && typeof onClick === "function") {
        card.onclick = onClick;
    }
    return card;
}

function getPlayerBoardBox(playerId) {
    const boardEl = document.getElementById("bid-status-board");
    if (!boardEl) return null;
    const boxes = boardEl.querySelectorAll(".bid-box");
    const idx = game.players.findIndex((p) => p.id === playerId);
    if (idx !== -1 && boxes[idx]) {
        return boxes[idx];
    }
    return null;
}

function getNextOwnedSlotRect(cardWidth = 92, cardHeight = 131.56) {
    const ownedListEl = document.getElementById("owned-cards-list");
    if (!ownedListEl) return null;
    const listRect = ownedListEl.getBoundingClientRect();
    const existingCards = ownedListEl.querySelectorAll(".game-card, .card");
    const gap = 10;

    if (existingCards.length === 0) {
        return {
            left: listRect.left,
            top: listRect.top,
            width: cardWidth,
            height: cardHeight
        };
    }

    const lastCard = existingCards[existingCards.length - 1];
    const lastRect = lastCard.getBoundingClientRect();
    const nextLeft = lastRect.right + gap;

    if (nextLeft + cardWidth <= listRect.right + 4) {
        return {
            left: nextLeft,
            top: lastRect.top,
            width: lastRect.width || cardWidth,
            height: lastRect.height || cardHeight
        };
    }

    return {
        left: listRect.left,
        top: lastRect.bottom + gap,
        width: lastRect.width || cardWidth,
        height: lastRect.height || cardHeight
    };
}

function animateCardSlideAndFade({
    cardValue,
    isCheck = false,
    fromRect,
    toRect,
    durationMs = 520,
    fadeOutAtEnd = true,
    onArrive = null
}) {
    if (!fromRect || !toRect) {
        if (typeof onArrive === "function") onArrive();
        return;
    }

    const flyer = document.createElement("div");
    flyer.className = "flying-card-overlay";
    flyer.style.left = `${fromRect.left}px`;
    flyer.style.top = `${fromRect.top}px`;
    flyer.style.width = `${fromRect.width}px`;
    flyer.style.height = `${fromRect.height}px`;
    flyer.style.opacity = "1";
    flyer.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease`;

    const face = document.createElement("div");
    face.className = "game-card";
    face.style.width = "100%";
    face.style.height = "100%";
    if (isCheck) {
        face.style.background = "#d4efdf";
        face.style.borderColor = "#27ae60";
        face.innerHTML = createCheckCardInnerHTML(cardValue);
    } else {
        face.innerHTML = createPropertyCardInnerHTML(cardValue);
    }

    flyer.appendChild(face);
    document.body.appendChild(flyer);

    const dx = toRect.left - fromRect.left;
    const dy = toRect.top - fromRect.top;
    const scaleX = toRect.width / (fromRect.width || 1);
    const scaleY = toRect.height / (fromRect.height || 1);

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            flyer.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scaleX}, ${scaleY})`;
        });
    });

    setTimeout(() => {
        if (fadeOutAtEnd) {
            flyer.style.opacity = "0";
            setTimeout(() => {
                flyer.remove();
                if (typeof onArrive === "function") onArrive();
            }, 180);
        } else {
            // 到着と同時に実カードを配置し、オーバーレイを即座に外して二重表示を防ぐ
            if (typeof onArrive === "function") {
                onArrive();
            }
            requestAnimationFrame(() => {
                flyer.remove();
            });
        }
    }, durationMs);
}

function triggerWonPropertyAnimations(newlyAcquiredByPlayer) {
    const marketListEl = document.getElementById("card-tracker-list");
    const marketCardEls = marketListEl ? Array.from(marketListEl.querySelectorAll(".game-card, .card")) : [];

    newlyAcquiredByPlayer.forEach(({ playerId, cardVal }) => {
        const isMe = playerId === window.myId;
        const playerBox = getPlayerBoardBox(playerId);
        const targetRect = isMe
            ? getNextOwnedSlotRect(92, 131.56) || (playerBox ? playerBox.getBoundingClientRect() : null)
            : playerBox
                ? playerBox.getBoundingClientRect()
                : null;

        if (!targetRect) {
            if (isMe) {
                consumeOnePendingOwned(playerId, cardVal);
                renderOwnedCards();
            }
            return;
        }

        let sourceRect = null;
        const matchedIdx = marketCardEls.findIndex((el) => {
            if (el.dataset.animConsumed === "true") return false;
            const nums = el.querySelectorAll(".card-num");
            return nums.length > 0 && String(nums[0].textContent).trim() === String(cardVal);
        });

        if (matchedIdx !== -1) {
            const matchedEl = marketCardEls[matchedIdx];
            matchedEl.dataset.animConsumed = "true";
            sourceRect = matchedEl.getBoundingClientRect();
            matchedEl.style.visibility = "hidden";
        } else if (marketListEl) {
            const listRect = marketListEl.getBoundingClientRect();
            sourceRect = {
                left: listRect.left + 16,
                top: listRect.top + 36,
                width: 92,
                height: 131.56
            };
        }

        if (!sourceRect) {
            if (isMe) {
                consumeOnePendingOwned(playerId, cardVal);
                renderOwnedCards();
            }
            return;
        }

        const destRect = isMe
            ? targetRect
            : {
                  left: targetRect.left + targetRect.width / 2 - 36,
                  top: targetRect.top + 34,
                  width: 72,
                  height: 102.96
              };

        animateCardSlideAndFade({
            cardValue: cardVal,
            isCheck: false,
            fromRect: sourceRect,
            toRect: destRect,
            durationMs: 520,
            fadeOutAtEnd: !isMe,
            onArrive: () => {
                if (isMe) {
                    consumeOnePendingOwned(playerId, cardVal);
                    renderOwnedCards();
                }
            }
        });
    });
}

function triggerSellResolutionSlideAnimations(submittedSnapshotList) {
    const boardEl = document.getElementById("bid-status-board");
    if (!boardEl) return;
    const boxes = boardEl.querySelectorAll(".bid-box");

    submittedSnapshotList.forEach(({ playerId, cardVal, playerIndex }) => {
        const box = boxes[playerIndex] || getPlayerBoardBox(playerId);
        if (!box || !cardVal) return;

        const slotEl = box.querySelector(".sell-card-slot");
        const revealedEl = slotEl ? slotEl.querySelector(".sell-revealed-card, .flip-card") : null;
        const sourceRect = revealedEl
            ? revealedEl.getBoundingClientRect()
            : slotEl
                ? slotEl.getBoundingClientRect()
                : box.getBoundingClientRect();

        if (revealedEl) {
            revealedEl.style.visibility = "hidden";
        }

        const boxRect = box.getBoundingClientRect();
        const destRect = {
            left: boxRect.left + boxRect.width / 2 - 36,
            top: boxRect.top + 28,
            width: 72,
            height: 102.96
        };

        animateCardSlideAndFade({
            cardValue: cardVal,
            isCheck: false,
            fromRect: sourceRect,
            toRect: destRect,
            durationMs: 520,
            fadeOutAtEnd: true
        });
    });
}

function detectStateTransitions() {
    const newlyAcquired = [];
    const currentSnapshotMap = new Map();

    (game.players || []).forEach((p, idx) => {
        const prev = prevPlayerSnapshot.get(p.id);
        const historyArr = Array.isArray(p.history) ? [...p.history] : [];
        currentSnapshotMap.set(p.id, {
            history: historyArr,
            hasPassed: Boolean(p.hasPassed),
            bid: Number(p.bid || 0),
            index: idx
        });

        if (prev && game.phase === "BID") {
            const prevCounts = new Map();
            prev.history.forEach((v) => prevCounts.set(v, (prevCounts.get(v) || 0) + 1));
            historyArr.forEach((v) => {
                const count = prevCounts.get(v) || 0;
                if (count > 0) {
                    prevCounts.set(v, count - 1);
                } else {
                    newlyAcquired.push({ playerId: p.id, cardVal: v });
                    if (p.id === window.myId) {
                        addPendingOwned(p.id, v);
                    }
                }
            });
        }
    });

    if (newlyAcquired.some((item) => item.playerId === window.myId)) {
        // 新規獲得分を「獲得済み」欄から一時除外した状態で再描画し、スライド後に左詰めで収める
        renderOwnedCards();
    }

    const alivePlayers = (game.players || []).filter((pl) => pl.alive);
    const allSubmittedNow =
        game.phase === "SELL" && alivePlayers.length > 0 && alivePlayers.every((pl) => pl.hasPassed);

    if (allSubmittedNow && !prevSellAllSubmitted) {
        sellCardsRevealed = false;
        if (sellRevealTimer) {
            clearTimeout(sellRevealTimer);
        }
        const snapshotForSlide = (game.players || [])
            .filter((p) => p.alive && p.hasPassed && p.bid)
            .map((p) => ({
                playerId: p.id,
                cardVal: p.bid,
                playerIndex: game.players.findIndex((gp) => gp.id === p.id)
            }));

        sellRevealTimer = setTimeout(() => {
            sellCardsRevealed = true;
            triggerSellResolutionSlideAnimations(snapshotForSlide);
            updateUI();
        }, 850);
    } else if (!allSubmittedNow) {
        sellCardsRevealed = false;
    }

    prevSellAllSubmitted = allSubmittedNow;
    prevPlayerSnapshot = currentSnapshotMap;

    if (newlyAcquired.length > 0) {
        triggerWonPropertyAnimations(newlyAcquired);
    }
}

export function updateUI() {
    const setupContainer = document.getElementById("setup-container");
    const lobbyContainer = document.getElementById("lobby-container");
    const gameContainer = document.getElementById("game-container");

    const lobbyDisplay = document.getElementById("lobby-current-room-id");
    if (lobbyDisplay) {
        lobbyDisplay.textContent = currentRoomId || "----";
    }

    const isForcedDebugGame =
        gameContainer && gameContainer.style.display === "block" && Array.isArray(game.players) && game.players.length > 0;

    if ((!window.myId || !currentRoomId) && !isForcedDebugGame) {
        if (setupContainer) setupContainer.style.display = "block";
        if (lobbyContainer) lobbyContainer.style.display = "none";
        if (gameContainer) gameContainer.style.display = "none";
        return;
    }

    if (!isForcedDebugGame) {
        if (setupContainer) setupContainer.style.display = "none";

        if (!isFirstSyncReceived) {
            if (lobbyContainer) lobbyContainer.style.display = "block";
            if (gameContainer) gameContainer.style.display = "none";
        } else if (game.isGameStarted) {
            if (lobbyContainer) lobbyContainer.style.display = "none";
            if (gameContainer) gameContainer.style.display = "block";
        } else {
            if (lobbyContainer) lobbyContainer.style.display = "block";
            if (gameContainer) gameContainer.style.display = "none";
        }
    }

    const roleDisplayEl = document.getElementById("role-display");
    if (roleDisplayEl) {
        if (!game.isGameStarted) {
            roleDisplayEl.innerText = isHost ? "👑 ホスト（待機中）" : "🟢 ゲスト（接続済み・待機中）";
            roleDisplayEl.style.color = "#2c3e50";
        } else if (game.players) {
            if (game.phase === "SELL") {
                const me = game.players.find((p) => p.id === window.myId);
                if (me && !me.hasPassed) {
                    roleDisplayEl.innerText = "物件カードを1枚選んで裏向きに提示してください。";
                    roleDisplayEl.style.color = "#e74c3c";
                } else {
                    const waitingCount = game.players.filter((p) => !p.hasPassed && p.alive).length;
                    roleDisplayEl.innerText = `提示済みです。他 ${waitingCount}人 の提示を待っています...`;
                    roleDisplayEl.style.color = "#2c3e50";
                }
            } else {
                const currentTurnPlayer = game.players[game.turnIndex];
                if (currentTurnPlayer) {
                    if (currentTurnPlayer.id === window.myId) {
                        roleDisplayEl.innerText = "あなたのターンです。行動を選択してください。";
                        roleDisplayEl.style.color = "#e74c3c";
                    } else {
                        roleDisplayEl.innerText = `${currentTurnPlayer.name} の手番を待っています...`;
                        roleDisplayEl.style.color = "#2c3e50";
                    }
                }
            }
        }
    }

    const startBtn = document.getElementById("start-game-btn");
    if (startBtn) startBtn.style.display = isHost && !game.isGameStarted ? "block" : "none";

    const nextRoundBtn = document.getElementById("next-round-btn");
    if (nextRoundBtn) {
        nextRoundBtn.style.display =
            isHost && game.isGameStarted && typeof game.isGameEnded === "function" && game.isGameEnded()
                ? "block"
                : "none";
    }

    const abortBtn = document.getElementById("host-abort-btn");
    if (abortBtn) {
        abortBtn.style.display = isHost && game.isGameStarted ? "block" : "none";
    }

    if (!game.isGameStarted) {
        prevSellAllSubmitted = false;
        prevMarketSignature = "";
        prevPlayerSnapshot = new Map();
        sellCardsRevealed = false;
        pendingOwnedByPlayer.clear();
        renderLobbyPlayerList();
    } else if (game.players) {
        renderSidePlayerList();
        renderBidStatusBoard();
        renderMarket();
        renderConsoleAndHand();
        renderOwnedCards();
        detectStateTransitions();
    }

    renderCustomSettingsUI();

    if (game.isGameStarted && game.players && game.players.length > 0 && currentRoomId) {
        const myGameData = game.players.find((p) => p.id === window.myId);
        if (myGameData && myGameData.coins === undefined) {
            sendRequestSync();
        }
    }
}

function renderLobbyPlayerList() {
    const listEl = document.getElementById("lobby-player-list");
    if (!listEl) return;
    listEl.innerHTML = "";

    rawPlayerList.forEach((p) => {
        const item = document.createElement("div");
        item.className = "lobby-player-item";
        if (p.disconnected) item.classList.add("player-disconnected");

        const nameGroup = document.createElement("div");
        nameGroup.className = "lobby-player-name-group";

        const nameSpan = document.createElement("span");
        nameSpan.className = "lobby-player-name";
        const hostCrown = p.isHost ? "👑 " : "";
        nameSpan.innerText = `${hostCrown}${p.name}`;

        const badge = document.createElement("span");
        badge.className = "score-badge";
        badge.innerText = `${p.wins || 0}勝`;

        nameGroup.appendChild(nameSpan);
        nameGroup.appendChild(badge);
        item.appendChild(nameGroup);

        if (isHost && p.id !== window.myId) {
            const btnGroup = document.createElement("div");
            btnGroup.className = "host-action-group";

            const transBtn = document.createElement("button");
            transBtn.className = "btn-host-transfer lobby-action-btn";
            transBtn.innerText = "権限譲渡";
            transBtn.onclick = () => sendTransferHost(p.id);

            const kickBtn = document.createElement("button");
            kickBtn.className = "btn-danger lobby-action-btn";
            kickBtn.innerText = "キック";
            kickBtn.onclick = () => sendKickPlayer(p.id);

            btnGroup.appendChild(transBtn);
            btnGroup.appendChild(kickBtn);
            item.appendChild(btnGroup);
        }

        listEl.appendChild(item);
    });
}

function renderSidePlayerList() {
    const sideEl = document.getElementById("game-side-players");
    if (!sideEl) return;
    sideEl.innerHTML = "";

    rawPlayerList.forEach((p) => {
        const pInGame = game.players.find((gp) => gp.id === p.id);
        if (!pInGame) return;

        const card = document.createElement("div");
        card.className = "side-player-card";
        if (p.disconnected) card.classList.add("player-disconnected");

        if (game.phase === "BID") {
            const currentTurnPlayer = game.players[game.turnIndex];
            if (currentTurnPlayer && currentTurnPlayer.id === p.id) {
                card.classList.add("active-turn");
            }
        }

        const hostCrown = p.isHost ? "👑 " : "";
        const nameDiv = document.createElement("div");
        nameDiv.className = "side-player-name";
        nameDiv.innerHTML = `<span>${hostCrown}${p.name}</span> <span class="score-badge">${p.wins || 0}勝</span>`;
        card.appendChild(nameDiv);

        const statsDiv = document.createElement("div");
        statsDiv.className = "side-player-stats";
        if (game.phase === "BID") {
            const passedText = pInGame.hasPassed ? "🏳️ パス済" : "🔨 参戦中";
            statsDiv.innerHTML = `<span>${passedText}</span> <span>🪙 ${pInGame.coins}k$</span>`;
        } else {
            statsDiv.innerHTML = `<span>💵 獲得額: $${pInGame.score || 0},000</span>`;
        }
        card.appendChild(statsDiv);
        sideEl.appendChild(card);
    });
}

function renderBidStatusBoard() {
    const boardEl = document.getElementById("bid-status-board");
    if (!boardEl) return;
    boardEl.innerHTML = "";

    const alivePlayers = game.players.filter((pl) => pl.alive);
    const allSubmittedNow =
        game.phase === "SELL" && alivePlayers.length > 0 && alivePlayers.every((pl) => pl.hasPassed);
    const justOpenedSellCards = allSubmittedNow && !prevSellAllSubmitted;

    game.players.forEach((p, idx) => {
        const box = document.createElement("div");
        box.className = "bid-box";

        if (p.id === window.myId) box.classList.add("current-player");
        if (game.phase === "BID" && p.hasPassed) box.classList.add("passed-out");
        const rawInfo = rawPlayerList.find((rp) => rp.id === p.id);
        if (rawInfo && rawInfo.disconnected) box.classList.add("player-disconnected");

        const textContainer = document.createElement("div");
        textContainer.style.fontSize = "0.85rem";

        if (game.phase === "BID") {
            const statusStr = p.hasPassed ? " <span style='color:#7f8c8d; font-weight:normal;'>(パス)</span>" : "";
            textContainer.innerHTML = `<strong>${p.name}</strong>: <span style='color:#e67e22; font-weight:bold;'>${p.bid || 0}</span> k$${statusStr}`;
            box.appendChild(textContainer);

            const coinPool = document.createElement("div");
            coinPool.className = "coin-pool";
            box.appendChild(coinPool);

            boardEl.appendChild(box);

            const coinCount = p.bid || 0;
            for (let i = 0; i < coinCount; i++) {
                const coin = document.createElement("div");
                coin.className = "placed-field-coin";
                coin.innerText = "1k";
                coinPool.appendChild(coin);

                setTimeout(() => {
                    coin.classList.add("fade-in-active");
                }, i * 40);
            }
        } else {
            textContainer.innerHTML = `<strong>${p.name}</strong>`;
            box.appendChild(textContainer);

            const submissionSlot = document.createElement("div");
            submissionSlot.className = "sell-card-slot";

            if (p.hasPassed && p.bid) {
                if (allSubmittedNow && !sellCardsRevealed) {
                    submissionSlot.appendChild(
                        createPropertyCardElement(p.bid, {
                            clickable: false,
                            animateFlip: true,
                            flipDelayMs: justOpenedSellCards ? idx * 90 : 0,
                            extraWrapperClass: "sell-revealed-card"
                        })
                    );
                } else if (!allSubmittedNow) {
                    submissionSlot.appendChild(createFaceDownCardElement("submitted-face-down"));
                }
            } else {
                const waitingSpan = document.createElement("span");
                waitingSpan.style.cssText = "color:#7f8c8d; font-size:0.8rem;";
                waitingSpan.innerText = "⏳ 選択中...";
                submissionSlot.appendChild(waitingSpan);
            }

            box.appendChild(submissionSlot);
            boardEl.appendChild(box);
        }
    });
}

function renderMarket() {
    const listEl = document.getElementById("card-tracker-list");
    const titleEl = document.getElementById("market-title-text");
    if (!listEl) return;
    listEl.innerHTML = "";

    const deckContainer = document.getElementById("deck-pile-container");
    if (deckContainer) {
        deckContainer.innerHTML = "";
    }

    if (titleEl) {
        titleEl.innerText = game.phase === "BID" ? "競売にかけられた物件" : "オープンされた小切手 (ドル札)";
    }

    const displayMarket = game.phase === "SELL" ? [...(game.market || [])].reverse() : (game.market || []);
    const currentSignature = `${game.phase}:${displayMarket.join(",")}`;
    const shouldAnimateOpen = currentSignature !== prevMarketSignature && displayMarket.length > 0;
    prevMarketSignature = currentSignature;

    if (displayMarket.length === 0) {
        const emptyText = document.createElement("p");
        emptyText.style.color = "#7f8c8d";
        emptyText.style.margin = "0";
        emptyText.innerText = "場にオープンされたカードはありません";
        listEl.appendChild(emptyText);
    } else {
        displayMarket.forEach((val, idx) => {
            if (game.phase === "BID") {
                listEl.appendChild(
                    createPropertyCardElement(val, {
                        clickable: false,
                        animateFlip: shouldAnimateOpen,
                        flipDelayMs: idx * 80
                    })
                );
            } else {
                const card = createFlippableCardElement({
                    frontHTML: createCheckCardInnerHTML(val),
                    backHTML: `
                        <div style="font-size:0.75rem; opacity:0.9;">💵</div>
                        <div class="card-illustration" style="font-size: 1.6rem; margin: 2px 0;">💵</div>
                        <div style="font-size: 0.7rem; font-weight: bold;">CHECK</div>
                    `,
                    startFlipped: shouldAnimateOpen,
                    flipDelayMs: idx * 80,
                    frontExtraStyle: "background: #d4efdf; border-color: #27ae60;",
                    clickable: false
                });
                listEl.appendChild(card);
            }
        });
    }

    const deckCount = game.isGameStarted && game.deck ? game.deck.length : 0;
    if (deckCount > 0 && deckContainer) {
        const deckCard = document.createElement("div");
        deckCard.className = "deck-card";
        deckCard.innerHTML = `
            <div style="font-size:0.75rem; opacity:0.8;">🎴</div>
            <div class="card-illustration" style="font-size: 2rem; margin: 5px 0;">🎴</div>
            <div style="font-size: 0.75rem; font-weight: bold;">残り ${deckCount} 枚</div>
            <div style="font-size:0.75rem; opacity:0.8;">x${deckCount}</div>
        `;
        deckContainer.appendChild(deckCard);
    }
}

function renderOwnedCards() {
    const ownedListEl = document.getElementById("owned-cards-list");
    if (!ownedListEl) return;
    ownedListEl.innerHTML = "";
    ownedListEl.style.display = "flex";
    ownedListEl.style.flexWrap = "wrap";
    ownedListEl.style.justifyContent = "flex-start";
    ownedListEl.style.alignItems = "flex-end";
    ownedListEl.style.gap = "10px";

    const me = game.players.find((p) => p.id === window.myId);
    const displayHistory = getDisplayHistoryForPlayer(me);
    if (displayHistory.length === 0) {
        ownedListEl.innerHTML = "<span style='color:#7f8c8d; font-size:0.85rem;'>まだ獲得した物件はありません</span>";
        return;
    }

    displayHistory.forEach((val) => {
        if (!val) return;
        ownedListEl.appendChild(createPropertyCardElement(val, { clickable: false }));
    });
}

function renderConsoleAndHand() {
    const consoleInfo = document.getElementById("console-info-text");
    const cardArea = document.getElementById("card-area");
    if (!cardArea) return;
    cardArea.innerHTML = "";

    const me = game.players.find((p) => p.id === window.myId);
    if (!me || !me.alive) return;

    const currentTurnPlayer = game.players[game.turnIndex];
    const isMyTurn = currentTurnPlayer && currentTurnPlayer.id === window.myId;

    if (game.phase === "BID") {
        const currentHighest = Math.max(...game.players.map((p) => Number(p.bid || 0)), 0);
        const minNeed = currentHighest + 1;
        const myCurrentBid = me.bid || 0;
        const canAffordBid = me.coins >= minNeed;

        if (consoleInfo) {
            consoleInfo.innerHTML = `あなたの現在の入札値: <strong>${myCurrentBid}</strong> k$ | あなたの手持ちコイン: <strong>${me.coins}</strong> 枚 | 次に必要な最低値: <strong>${minNeed}</strong> k$`;
        }

        const bidBtn = document.getElementById("submit-bid-btn");
        const passBtn = document.getElementById("submit-pass-btn");
        if (bidBtn && passBtn) {
            if (isMyTurn && !me.hasPassed) {
                bidBtn.style.display = canAffordBid ? "inline-block" : "none";
                passBtn.style.display = "inline-block";
                bidBtn.disabled = !canAffordBid;
                passBtn.disabled = false;

                bidBtn.onclick = () => {
                    if (currentSelectedCoins < minNeed) {
                        alert(`入札額が足りません！最低 ${minNeed}k$ 以上になるようにコインを選んでください。`);
                        return;
                    }
                    if (currentSelectedCoins > me.coins) {
                        alert("手持ちのコイン以上の入札はできません。");
                        return;
                    }
                    sendPlayerAction(currentSelectedCoins);
                    currentSelectedCoins = 0;
                };

                passBtn.onclick = () => {
                    sendPlayerAction(-1);
                    currentSelectedCoins = 0;
                };
            } else {
                bidBtn.style.display = "none";
                passBtn.style.display = "none";
                bidBtn.disabled = true;
                passBtn.disabled = true;
            }
        }

        if (me.hasPassed) {
            cardArea.innerHTML = "<p style='color:#7f8c8d;'>このラウンドはパスアウトしました。全員の競り終了を待っています...</p>";
            return;
        }

        if (isMyTurn && canAffordBid && currentSelectedCoins < minNeed) {
            currentSelectedCoins = minNeed;
        }

        const coinContainer = document.createElement("div");
        coinContainer.className = "coin-buttons";
        for (let i = 1; i <= me.coins; i++) {
            const coinBtn = document.createElement("div");
            coinBtn.className = "coin-btn";
            if (canAffordBid && i === currentSelectedCoins) {
                coinBtn.classList.add("active");
            } else if (canAffordBid && i < currentSelectedCoins) {
                coinBtn.classList.add("active-faded");
            }
            coinBtn.innerHTML = `<span>${i}</span><span style="font-size:0.5rem;opacity:0.7;">k$</span>`;

            if (isMyTurn && canAffordBid && i >= minNeed) {
                coinBtn.onclick = () => {
                    currentSelectedCoins = i;
                    renderConsoleAndHand();
                };
            } else {
                coinBtn.classList.add("coin-disabled");
            }
            coinContainer.appendChild(coinBtn);
        }
        cardArea.appendChild(coinContainer);
    } else {
        if (consoleInfo) {
            consoleInfo.innerHTML = "提示する物件カード（手札）を1枚選んで場に出してください。";
        }

        const bidBtn = document.getElementById("submit-bid-btn");
        const passBtn = document.getElementById("submit-pass-btn");
        if (bidBtn && passBtn) {
            bidBtn.style.display = "none";
            passBtn.style.display = "none";
            bidBtn.disabled = true;
            passBtn.disabled = true;
        }

        if (me.hasPassed) {
            cardArea.innerHTML = "<p style='color:#2ecc71;'>物件を提示しました。全員のオープンを待っています...</p>";
            return;
        }

        if (Array.isArray(me.hand)) {
            me.hand.forEach((val) => {
                if (!val) return;
                cardArea.appendChild(
                    createPropertyCardElement(val, {
                        clickable: true,
                        onClick: () => {
                            if (confirm(`物件 No.${val} を提示しますか？`)) {
                                sendPlayerAction(val);
                            }
                        }
                    })
                );
            });
        }
    }
}

export function renderCustomSettingsUI() {
    const div = document.getElementById("integrated-custom-settings");
    if (!div) return;

    if (!div.hasAttribute("data-built")) {
        const titleText = isHost ? "⚙️ ルームカスタム設定 (ホスト権限)" : "📋 現在のルームカスタム設定 (閲覧のみ)";
        const disabledAttr = isHost ? "" : "disabled";

        div.innerHTML = `
            <h3 style="margin-top:0;">${titleText}</h3>
            <div style="background: rgba(0,0,0,0.03); padding: 10px; border-radius: 6px; margin-top: 5px; border: 1px solid #dcd1be;">
                <div class="setting-item" style="display:flex; justify-content:space-between; margin-bottom:8px;">
                    <span>初期配布コイン枚数 (🪙):</span>
                    <input type="number" id="cfg-initial-coins" min="5" max="30" ${disabledAttr} style="width:60px; padding:4px;">
                </div>
                <div class="setting-item" style="display:flex; justify-content:space-between;">
                    <span>1フェーズあたりのターン数:</span>
                    <input type="number" id="cfg-custom-turns" min="2" max="15" ${disabledAttr} style="width:60px; padding:4px;">
                </div>
            </div>
        `;
        div.setAttribute("data-built", "true");

        if (isHost) {
            document.getElementById("cfg-initial-coins")?.addEventListener("input", (e) => {
                const val = Math.min(30, Math.max(5, parseInt(e.target.value, 10) || 18));
                sendUpdateSettings({ initialCoins: val });
            });
            document.getElementById("cfg-custom-turns")?.addEventListener("input", (e) => {
                const val = Math.min(15, Math.max(2, parseInt(e.target.value, 10) || 5));
                sendUpdateSettings({ customTurns: val });
            });
        }
    }

    const coinInput = document.getElementById("cfg-initial-coins");
    const turnInput = document.getElementById("cfg-custom-turns");

    if (coinInput && document.activeElement !== coinInput) {
        coinInput.value = game.initialCoins || 18;
    }
    if (turnInput && document.activeElement !== turnInput) {
        turnInput.value = game.customTurns || 5;
    }

    if (!isHost) {
        div.style.opacity = "0.6";
        div.style.pointerEvents = "none";
        if (coinInput) coinInput.disabled = true;
        if (turnInput) turnInput.disabled = true;
    } else {
        div.style.opacity = "1.0";
        div.style.pointerEvents = "auto";
        if (coinInput) coinInput.disabled = false;
        if (turnInput) turnInput.disabled = false;
    }
}