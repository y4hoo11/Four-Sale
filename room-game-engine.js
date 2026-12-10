// room-game-engine.js
class RoomGameEngine {
    constructor() {
        this.isGameStarted = false;
        this.players = [];
        this.turnIndex = 0;
        this.logMessages = [];
        this.lastRoundWinnerId = null;

        // フォーセールのコアデータ
        this.phase = "BID"; // "BID" | "SELL"
        this.deck = [];
        this.market = [];
        this.highestBid = 0;

        // ルーム設定
        this.initialCoins = 18;
        this.customTurns = 5;

        // 互換用
        this.cardSettings = {};
        this.defaultCardSettings = {};
        this.drawSettings = { firstTurnCount: 0, everyTurnCount: 0 };
        this.isGameEndedStatus = false;
    }

    log(msg) {
        this.logMessages.push(msg);
        if (this.logMessages.length > 50) {
            this.logMessages.shift();
        }
    }

    initRound(rawPlayerList) {
        const activePlayers = rawPlayerList.filter((p) => !p.disconnected && !p.spectator);
        const pCount = activePlayers.length;

        if (pCount < 3 || pCount > 6) {
            return {
                ok: false,
                message: "フォーセールを遊ぶには3人〜6人のプレイヤー（接続中）が必要です。"
            };
        }

        this.isGameStarted = true;
        this.isGameEndedStatus = false;
        this.phase = "BID";
        this.highestBid = 0;
        this.turnIndex = 0;

        this.players = activePlayers.map((p) => ({
            id: p.id,
            name: p.name,
            coins: this.initialCoins,
            bid: 0,
            hasPassed: false,
            hand: [],
            checks: [],
            score: 0,
            alive: true,
            spectator: false,
            protected: false,
            history: []
        }));

        const turns = this.customTurns || 5;
        const targetCardCount = pCount * turns;

        const propertyDeck = [];
        while (propertyDeck.length < targetCardCount) {
            for (let i = 1; i <= 30; i++) {
                propertyDeck.push(i);
                if (propertyDeck.length === targetCardCount) break;
            }
        }

        this.shuffle(propertyDeck);
        this.deck = propertyDeck;

        this.log("🏢 <b>【フェーズ1: 物件の競り】が始まりました！</b>");
        this.log(`全員に初期資金として通貨チップ 🪙<b>${this.initialCoins}枚</b> が配られました。`);
        this.log(`（現在のプレイ人数: ${pCount}人 / 各フェーズ: ${turns}ターン / 山札の初期枚数: ${this.deck.length}枚）`);

        this.startLayout();
        return { ok: true };
    }

    startLayout() {
        this.highestBid = 0;
        this.players.forEach((p) => {
            p.bid = 0;
            p.hasPassed = false;
        });

        const count = this.players.filter((p) => p.alive).length;
        this.market = [];
        for (let i = 0; i < count; i++) {
            if (this.deck.length > 0) {
                this.market.push(this.deck.pop());
            }
        }

        this.market.sort((a, b) => a - b);

        if (this.phase === "BID") {
            this.log(`アンベール！場に物件が並びました：[ ${this.market.join(", ")} ]`);
        } else {
            this.log(`アンベール！場に小切手が並びました：[ ${this.market.map((v) => `$${v},000`).join(", ")} ]`);
            this.players.forEach((p) => {
                p.hasPassed = false;
            });
        }
    }

    playCard(playerId, actionValue) {
        if (!this.isGameStarted) return false;

        const p = this.players.find((pl) => pl.id === playerId);
        if (!p || !p.alive) return false;

        if (this.phase === "BID") {
            const currentTurnPlayer = this.players[this.turnIndex];
            if (!currentTurnPlayer || currentTurnPlayer.id !== playerId) {
                return false;
            }
            if (p.hasPassed) return false;

            if (actionValue === -1) {
                this.processPass(p);
                return true;
            }

            const bidAmount = parseInt(actionValue, 10);
            if (Number.isNaN(bidAmount)) return false;

            if (bidAmount <= Number(this.highestBid)) {
                this.log(`⚠️ 警告: ${p.name} の入札額(${bidAmount}枚)が最高入札額以下です。`);
                return false;
            }
            if (bidAmount > p.coins) {
                this.log(`⚠️ 警告: ${p.name} の所持コインが足りません。`);
                return false;
            }

            p.bid = bidAmount;
            this.highestBid = Math.max(...this.players.map((pl) => Number(pl.bid || 0)));
            this.log(`💰 ${p.name} が 🪙<b>${bidAmount}枚</b> を入札しました。`);
            this.advanceTurn();
            return true;
        }

        // SELL フェーズ
        if (p.hasPassed) return false;
        const cardVal = parseInt(actionValue, 10);
        if (!p.hand.includes(cardVal)) return false;

        p.bid = cardVal;
        p.hasPassed = true;
        p.hand = p.hand.filter((v) => v !== cardVal);

        this.log(`🏠 ${p.name} が物件を提示しました（裏向き）。`);

        const allSubmitted = this.players.every((pl) => pl.hasPassed || !pl.alive);
        if (allSubmitted) {
            this.resolveSellPhase();
        }
        return true;
    }

    processPass(p) {
        p.hasPassed = true;

        const rewardedProperty = this.market.shift();
        if (rewardedProperty !== undefined) {
            p.hand.push(rewardedProperty);
            p.history.push(rewardedProperty);
        }

        const payAmount = Math.ceil((p.bid || 0) / 2);
        p.coins -= payAmount;

        this.log(`🏳️ ${p.name} がパス。🪙${payAmount}枚 を支払い、物件 <b>No.${rewardedProperty}</b> を獲得。`);

        const activePlayers = this.players.filter((pl) => !pl.hasPassed && pl.alive);

        if (activePlayers.length === 1) {
            const lastPlayer = activePlayers[0];
            const topProperty = this.market.shift();
            if (topProperty !== undefined) {
                lastPlayer.hand.push(topProperty);
                lastPlayer.history.push(topProperty);
            }
            lastPlayer.coins -= (lastPlayer.bid || 0);

            this.log(`👑 ${lastPlayer.name} が競りに勝ち、🪙${lastPlayer.bid || 0}枚 で物件 <b>No.${topProperty}</b> を獲得。`);
            this.checkPhaseTransition();
        } else if (activePlayers.length === 0) {
            this.checkPhaseTransition();
        } else {
            this.highestBid = Math.max(
                0,
                ...this.players.filter((pl) => !pl.hasPassed && pl.alive).map((pl) => Number(pl.bid || 0))
            );
            this.advanceTurn();
        }
    }

    resolveSellPhase() {
        const aliveList = this.players.filter((p) => p.alive);
        const submitList = [...aliveList].sort((a, b) => (b.bid || 0) - (a.bid || 0));
        this.market.sort((a, b) => b - a);

        submitList.forEach((p, idx) => {
            const checkVal = this.market[idx];
            if (checkVal !== undefined) {
                p.checks.push(checkVal);
                p.score = p.checks.reduce((sum, v) => sum + v, 0);
                this.log(`💵 ${p.name} (物件:${p.bid}) ➡️ 小切手 <b>$${checkVal},000</b> を獲得！`);
            }
        });

        this.checkPhaseTransition();
    }

    advanceTurn() {
        const total = this.players.length;
        if (total === 0) return;
        for (let i = 0; i < total; i++) {
            this.turnIndex = (this.turnIndex + 1) % total;
            const candidate = this.players[this.turnIndex];
            if (candidate && candidate.alive && !candidate.hasPassed) {
                return;
            }
        }
    }

    onPlayerDisconnected(playerId) {
        if (!this.isGameStarted) return;
        const p = this.players.find((pl) => pl.id === playerId);
        if (!p) return;

        p.alive = false;
        p.hasPassed = true;
        p.hand = [];

        if (this.phase === "BID") {
            const currentTurnPlayer = this.players[this.turnIndex];
            if (currentTurnPlayer && currentTurnPlayer.id === playerId) {
                const activePlayers = this.players.filter((pl) => !pl.hasPassed && pl.alive);
                if (activePlayers.length === 1) {
                    const lastPlayer = activePlayers[0];
                    const topProperty = this.market.shift();
                    if (topProperty !== undefined) {
                        lastPlayer.hand.push(topProperty);
                        lastPlayer.history.push(topProperty);
                    }
                    lastPlayer.coins -= (lastPlayer.bid || 0);
                    this.log(`👑 ${lastPlayer.name} が競りに勝ち、🪙${lastPlayer.bid || 0}枚 で物件 <b>No.${topProperty}</b> を獲得。`);
                    this.checkPhaseTransition();
                } else if (activePlayers.length === 0) {
                    this.checkPhaseTransition();
                } else {
                    this.highestBid = Math.max(
                        0,
                        ...activePlayers.map((pl) => Number(pl.bid || 0))
                    );
                    this.advanceTurn();
                }
            }
        } else if (this.phase === "SELL") {
            const allSubmitted = this.players.every((pl) => pl.hasPassed || !pl.alive);
            if (allSubmitted) {
                this.resolveSellPhase();
            }
        }
    }

    checkPhaseTransition() {
        if (this.deck.length > 0) {
            this.startLayout();
            this.turnIndex = 0;
            if (this.players[0] && (!this.players[0].alive || this.players[0].hasPassed)) {
                this.advanceTurn();
            }
        } else if (this.phase === "BID") {
            this.phase = "SELL";
            this.log("💵 <b>【フェーズ2: 小切手の売却】に突入しました！</b>");
            this.log("手札の物件を1枚選んで一斉に出し、高い小切手を奪い合いましょう。");

            const baseCheckValues = [
                0, 0, 2, 2, 3, 3, 4, 4, 5, 5,
                6, 6, 7, 7, 8, 8, 9, 9, 10, 10,
                11, 11, 12, 12, 13, 13, 14, 14, 15, 15
            ];
            const uniqueChecks = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

            const pCount = this.players.filter((p) => p.alive).length || this.players.length;
            const turns = this.customTurns || 5;
            const targetCardCount = pCount * turns;

            let checkValues = [...baseCheckValues];

            if (targetCardCount > baseCheckValues.length) {
                const neededCount = targetCardCount - baseCheckValues.length;
                let addedCount = 0;
                while (addedCount < neededCount) {
                    const currentLoopCount = Math.min(neededCount - addedCount, uniqueChecks.length);
                    if (currentLoopCount === uniqueChecks.length) {
                        checkValues.push(...uniqueChecks);
                    } else {
                        for (let i = 1; i <= currentLoopCount; i++) {
                            const ratio = i / (currentLoopCount + 1);
                            const targetIdx = Math.floor(ratio * uniqueChecks.length);
                            checkValues.push(uniqueChecks[targetIdx]);
                        }
                    }
                    addedCount += currentLoopCount;
                }
            } else if (targetCardCount < baseCheckValues.length) {
                checkValues = checkValues.slice(0, targetCardCount);
            }

            this.shuffle(checkValues);
            this.deck = checkValues;
            this.players.forEach((p) => {
                p.history = [];
            });

            this.startLayout();
            this.turnIndex = 0;
            if (this.players[0] && (!this.players[0].alive || this.players[0].hasPassed)) {
                this.advanceTurn();
            }
        } else {
            this.endRound();
        }
    }

    endRound() {
        this.log("🏁 <b>ゲームが終了しました！最終決算を行います。</b>");
        let winnerName = null;
        let winnerId = null;
        let maxTotal = -1;

        this.players.forEach((p) => {
            const checkTotal = p.checks.reduce((sum, v) => sum + v, 0);
            const coinBonus = p.coins || 0;
            const finalScore = checkTotal + coinBonus;
            p.score = finalScore;
            this.log(`📊 ${p.name}: 小切手 <b>$${checkTotal},000</b> + 残りコイン <b>🪙${coinBonus}枚</b> ➡️ 最終スコア: <b>${finalScore}</b>`);
            if (finalScore > maxTotal) {
                maxTotal = finalScore;
                winnerName = p.name;
                winnerId = p.id;
            }
        });

        if (winnerName) {
            this.log(`🎉 🏆 勝者は <b>${winnerName}</b> です！おめでとうございます！`);
        }
        this.isGameEndedStatus = true;
        this.lastRoundWinnerId = winnerId;
    }

    abortGame() {
        this.isGameStarted = false;
        this.isGameEndedStatus = false;
        this.players.forEach((p) => {
            p.bid = 0;
            p.hasPassed = false;
        });
        this.log("🛑 ホストによってゲームが強制終了されました。");
    }

    isGameEnded() {
        return Boolean(this.isGameEndedStatus);
    }

    shuffle(array) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
    }
}

module.exports = { RoomGameEngine };