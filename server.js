require('dotenv').config();
require('dns').setDefaultResultOrder('ipv4first');
require('net').setDefaultAutoSelectFamily(false);
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const cookieParser = require('cookie-parser');

const {
    registerAuthRoutes,
    requireAuth,
    requireRole,
    parseCookies
} = require('./auth/oauth');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(express.static('public'));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });
const PORT = process.env.PORT || 3000;

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

pool.query('SELECT NOW()', (err) => {
    if (err) console.error('Erro ao conectar ao PostgreSQL', err.stack);
    else console.log('Conectado ao PostgreSQL com sucesso!');
});

// Rotas OAuth2 + PKCE (/auth/google, /auth/google/callback, /auth/logout)
registerAuthRoutes(app, pool);

// =========================================================================
// ENDPOINTS REST PROTEGIDOS COM AUTENTICAÇÃO E RBAC
// =========================================================================

// Dados do usuário logado (substitui leitura de JWT no front-end)
app.get('/api/me', requireAuth, async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT id, nick, email, role, (public_key IS NOT NULL) AS has_public_key FROM usuarios WHERE id = $1',
            [req.user.id]
        );
        if (result.rows.length === 0) return res.status(404).json({ message: 'Usuário não encontrado.' });
        res.json(result.rows[0]);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erro interno.' });
    }
});

// Salva a chave pública RSA gerada no navegador após o login OAuth2
app.post('/api/keys', requireAuth, async (req, res) => {
    const { publicKey } = req.body;
    if (!publicKey) return res.status(400).json({ message: 'publicKey é obrigatória.' });

    try {
        await pool.query('UPDATE usuarios SET public_key = $1 WHERE id = $2', [publicKey, req.user.id]);
        res.status(200).json({ message: 'Chave pública registrada.' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erro ao salvar chave pública.' });
    }
});

// Qualquer usuário autenticado pode listar salas (sem expor room_key!)
app.get('/api/rooms', requireAuth, async (req, res) => {
    try {
        const result = await pool.query('SELECT id, nome, data_criacao FROM salas ORDER BY nome');
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erro ao listar salas.' });
    }
});

// RBAC: apenas moderator ou admin podem criar salas via API REST
app.post('/api/rooms', requireAuth, requireRole('moderator', 'admin'), async (req, res) => {
    const nome = req.body.nome?.trim();
    if (!nome) {
        return res.status(400).json({ message: 'O nome da sala é obrigatório.' });
    }

    try {
        const roomKey = crypto.randomBytes(32).toString('hex');
        const result = await pool.query(
            'INSERT INTO salas (nome, room_key) VALUES ($1, $2) RETURNING id, nome, data_criacao',
            [nome, roomKey]
        );
        await broadcastRoomList();
        res.status(201).json({ message: 'Sala criada com sucesso.', sala: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ message: 'Já existe uma sala com esse nome.' });
        }
        console.error(err);
        res.status(500).json({ message: 'Erro ao criar sala.' });
    }
});

// RBAC: apenas admin pode excluir salas
app.delete('/api/rooms/:id', requireAuth, requireRole('admin'), async (req, res) => {
    try {
        await pool.query('DELETE FROM salas WHERE id = $1', [req.params.id]);
        await broadcastRoomList();
        res.json({ message: 'Sala removida com sucesso.' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erro ao remover sala.' });
    }
});

// RBAC: apenas admin pode auditar usuários cadastrados
app.get('/api/admin/users', requireAuth, requireRole('admin'), async (req, res) => {
    try {
        const result = await pool.query('SELECT id, email, nick, role FROM usuarios ORDER BY id');
        res.json(result.rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erro ao listar usuários.' });
    }
});

// =========================================================================
// LÓGICA DO SERVIDOR DE CHAT (WEBSOCKET AUTENTICADO VIA COOKIE + RBAC)
// =========================================================================

async function broadcastRoomList() {
    try {
        // Nunca enviar room_key no broadcast público!
        const result = await pool.query('SELECT id, nome, data_criacao FROM salas ORDER BY nome');
        const message = JSON.stringify({
            type: 'listaDeSalasAtualizada',
            salas: result.rows
        });
        wss.clients.forEach(client => {
            if (client.readyState === client.OPEN) client.send(message);
        });
    } catch (err) {
        console.error('Erro ao buscar salas:', err);
    }
}

wss.on('connection', (socket, req) => {
    try {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies.session_token;
        if (!token) {
            socket.close(1008, 'Não autenticado');
            return;
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        socket.userId = decoded.id;
        socket.nickname = decoded.nickname;
        socket.role = decoded.role;
    } catch {
        socket.close(1008, 'Token inválido');
        return;
    }

    broadcastRoomList();

    socket.on('message', async (message) => {
        try {
            const data = JSON.parse(message.toString());

            switch (data.type) {
                case 'criarSala': {
                    // RBAC no WebSocket: apenas moderator ou admin podem criar salas
                    if (!['moderator', 'admin'].includes(socket.role)) {
                        socket.send(JSON.stringify({
                            type: 'erro',
                            message: 'Apenas moderadores ou administradores podem criar salas.'
                        }));
                        return;
                    }
                    const roomKey = crypto.randomBytes(32).toString('hex');
                    const result = await pool.query(
                        'INSERT INTO salas (nome, room_key) VALUES ($1, $2) RETURNING id, nome',
                        [data.nome, roomKey]
                    );
                    await broadcastRoomList();
                    socket.send(JSON.stringify({ type: 'salaCriadaComSucesso', sala: result.rows[0] }));
                    break;
                }

                case 'entrarNaSala': {
                    socket.room = data.roomName;
                    const roomResult = await pool.query('SELECT room_key FROM salas WHERE nome = $1', [socket.room]);
                    const userResult = await pool.query('SELECT public_key FROM usuarios WHERE id = $1', [socket.userId]);

                    if (roomResult.rows.length > 0 && userResult.rows.length > 0 && userResult.rows[0].public_key) {
                        const roomKey = roomResult.rows[0].room_key;
                        const userPublicKey = crypto.createPublicKey({
                            key: JSON.parse(userResult.rows[0].public_key),
                            format: 'jwk'
                        });

                        const encryptedRoomKey = crypto.publicEncrypt(
                            {
                                key: userPublicKey,
                                padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                                oaepHash: 'sha256',
                            },
                            Buffer.from(roomKey, 'hex')
                        );

                        socket.send(JSON.stringify({
                            type: 'chaveDaSala',
                            encryptedKey: encryptedRoomKey.toString('base64')
                        }));
                    }
                    break;
                }

                case 'enviarMensagem': {
                    wss.clients.forEach(client => {
                        if (client.readyState === socket.OPEN && client.room === data.roomName) {
                            client.send(JSON.stringify({
                                type: 'novaMensagem',
                                nickname: socket.nickname, // Usa o nick autenticado do servidor
                                content: data.content
                            }));
                        }
                    });
                    break;
                }

                case 'atualizarNickname': {
                    const antigoNick = socket.nickname;
                    const novoNick = data.novoNickname;
                    await pool.query('UPDATE usuarios SET nick = $1 WHERE id = $2', [novoNick, socket.userId]);
                    socket.nickname = novoNick;
                    const updateMessage = JSON.stringify({
                        type: 'nicknameAtualizado',
                        userId: socket.userId,
                        antigoNickname: antigoNick,
                        novoNickname: novoNick
                    });
                    wss.clients.forEach(client => {
                        if (client.readyState === client.OPEN) client.send(updateMessage);
                    });
                    break;
                }
            }
        } catch (err) {
            console.error('Erro no processamento da mensagem WebSocket:', err);
        }
    });
});

server.listen(PORT, () => {
    console.log(`Servidor rodando em http://localhost:${PORT}`);
});