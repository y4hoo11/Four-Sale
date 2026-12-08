// server.js
const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

// 静的ファイルを配信
app.use(express.static(path.join(__dirname)));

io.on("connection", (socket) => {
    console.log("クライアント接続:", socket.id);

    socket.on("ping_test", (payload) => {
        console.log("ping_test 受信:", payload);
        socket.emit("pong_test", { received: payload, time: Date.now() });
    });

    socket.on("disconnect", () => {
        console.log("クライアント切断:", socket.id);
    });
});

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});