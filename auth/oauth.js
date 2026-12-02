const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

// Cache simples em memória para evitar baixar as chaves do Google a cada login
let jwksCache = { keys: [], expiresAt: 0 };

async function getGooglePublicKey(kid) {
    const now = Date.now();
    if (now >= jwksCache.expiresAt || !jwksCache.keys.some(k => k.kid === kid)) {
        const res = await fetch(GOOGLE_JWKS_URL);
        if (!res.ok) throw new Error('Falha ao obter JWKS do Google.');
        const data = await res.json();
        jwksCache = {
            keys: data.keys,
            expiresAt: now + 60 * 60 * 1000 // 1 hora
        };
    }

    const jwk = jwksCache.keys.find(k => k.kid === kid);
    if (!jwk) throw new Error(`Chave pública (kid=${kid}) não encontrada no JWKS.`);

    return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

async function verifyGoogleIdToken(idToken) {
    const decodedComplete = jwt.decode(idToken, { complete: true });
    if (!decodedComplete || !decodedComplete.header?.kid) {
        throw new Error('ID Token malformado ou sem kid no cabeçalho.');
    }

    const publicKey = await getGooglePublicKey(decodedComplete.header.kid);

    // Valida assinatura RS256, expiração (exp), audiência (aud) e emissor (iss)
    return jwt.verify(idToken, publicKey, {
        algorithms: ['RS256'],
        audience: process.env.GOOGLE_CLIENT_ID,
        issuer: ['https://accounts.google.com', 'accounts.google.com']
    });
}

// Gera code_verifier e code_challenge (S256) conforme RFC 7636
function generatePKCE() {
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');
    return { codeVerifier, codeChallenge };
}

function generateState() {
    return crypto.randomBytes(16).toString('hex');
}

// Parse simples de cookies para uso no handshake do WebSocket
function parseCookies(cookieHeader = '') {
    return cookieHeader.split(';').reduce((acc, part) => {
        const [key, ...val] = part.trim().split('=');
        if (key) acc[key] = decodeURIComponent(val.join('='));
        return acc;
    }, {});
}

// Middleware: exige usuário autenticado via cookie HttpOnly
function requireAuth(req, res, next) {
    const token = req.cookies.session_token;
    if (!token) {
        return res.status(401).json({ message: 'Não autenticado.' });
    }
    try {
        req.user = jwt.verify(token, process.env.JWT_SECRET);
        next();
    } catch {
        return res.status(401).json({ message: 'Sessão inválida ou expirada.' });
    }
}

// Middleware RBAC: restringe acesso por papel (user, moderator, admin)
function requireRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                message: `Acesso negado. Requer papel: ${allowedRoles.join(' ou ')}.`
            });
        }
        next();
    };
}

// Registra as rotas OAuth2/OIDC no Express
function registerAuthRoutes(app, pool) {
    // 1. Inicia o Authorization Code Flow + PKCE
    app.get('/auth/google', (req, res) => {
        const state = generateState();
        const { codeVerifier, codeChallenge } = generatePKCE();

        const cookieOpts = {
            httpOnly: true,
            sameSite: 'lax',
            secure: process.env.NODE_ENV === 'production',
            maxAge: 10 * 60 * 1000 // 10 minutos
        };

        res.cookie('oauth_state', state, cookieOpts);
        res.cookie('oauth_verifier', codeVerifier, cookieOpts);

        const params = new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID,
            redirect_uri: process.env.GOOGLE_REDIRECT_URI,
            response_type: 'code',
            scope: 'openid email profile', // Menor privilégio
            state,
            code_challenge: codeChallenge,
            code_challenge_method: 'S256',
            prompt: 'select_account'
        });

        res.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`);
    });

    // 2. Callback do Google: valida state em tempo constante, troca code + verifier por tokens
    app.get('/auth/google/callback', async (req, res) => {
        const { code, state } = req.query;
        const savedState = req.cookies.oauth_state;
        const codeVerifier = req.cookies.oauth_verifier;

        res.clearCookie('oauth_state');
        res.clearCookie('oauth_verifier');

        // Comparação em tempo constante usando tamanho em bytes (evita timing attacks e RangeError com UTF-8)
        const stateBuf = typeof state === 'string' ? Buffer.from(state, 'utf8') : null;
        const savedStateBuf = typeof savedState === 'string' ? Buffer.from(savedState, 'utf8') : null;
        const validState = Boolean(
            stateBuf &&
            savedStateBuf &&
            stateBuf.length === savedStateBuf.length &&
            crypto.timingSafeEqual(stateBuf, savedStateBuf)
        );

        if (!code || !validState || !codeVerifier) {
            return res.redirect('/index.html?error=invalid_state');
        }

        try {
            // Troca do authorization_code + code_verifier no back-channel (HTTPS)
            const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: process.env.GOOGLE_CLIENT_ID,
                    client_secret: process.env.GOOGLE_CLIENT_SECRET,
                    code,
                    code_verifier: codeVerifier,
                    grant_type: 'authorization_code',
                    redirect_uri: process.env.GOOGLE_REDIRECT_URI
                })
            });

            const tokenData = await tokenResponse.json();
            if (!tokenResponse.ok || !tokenData.id_token) {
                console.error('Erro na troca de token Google:', tokenData);
                return res.redirect('/index.html?error=token_exchange_failed');
            }

            // Defesa em profundidade: rejeita escopos inesperados/excessivos
            const allowedScopes = new Set([
                'openid',
                'email',
                'profile',
                'https://www.googleapis.com/auth/userinfo.email',
                'https://www.googleapis.com/auth/userinfo.profile'
            ]);
            const grantedScopes = (tokenData.scope || '').split(' ').filter(Boolean);
            const unexpectedScopes = grantedScopes.filter(s => !allowedScopes.has(s));
            if (unexpectedScopes.length > 0) {
                console.warn('[SEGURANÇA] Escopos excessivos detectados e rejeitados:', unexpectedScopes);
                return res.redirect('/index.html?error=excessive_scope');
            }

            // Valida assinatura criptográfica via JWKS, exp, iss e aud
            const idTokenPayload = await verifyGoogleIdToken(tokenData.id_token);

            const { sub: googleSub, email, name } = idTokenPayload;
            const defaultNick = (name || email.split('@')[0]).slice(0, 50);

            // Upsert do usuário no PostgreSQL
            let userResult = await pool.query(
                'SELECT id, username, nick, email, role FROM usuarios WHERE google_sub = $1',
                [googleSub]
            );

            let user;
            if (userResult.rows.length === 0) {
                const insert = await pool.query(
                    `INSERT INTO usuarios (username, email, google_sub, nick, role)
                     VALUES ($1, $2, $3, $4, 'user')
                     RETURNING id, username, nick, email, role`,
                    [email, email, googleSub, defaultNick]
                );
                user = insert.rows[0];
            } else {
                user = userResult.rows[0];
            }

            // Emite cookie de sessão HttpOnly (padrão BFF: token não fica exposto ao JS)
            const sessionJwt = jwt.sign(
                { id: user.id, nickname: user.nick, email: user.email, role: user.role },
                process.env.JWT_SECRET,
                { expiresIn: '8h' }
            );

            res.cookie('session_token', sessionJwt, {
                httpOnly: true,
                sameSite: 'lax',
                secure: process.env.NODE_ENV === 'production',
                maxAge: 8 * 60 * 60 * 1000
            });

            res.redirect('/lobby.html');
        } catch (err) {
            console.error('Erro no callback OAuth2:', err);
            res.redirect('/index.html?error=server_error');
        }
    });

    // 3. Logout seguro (limpa cookie HttpOnly)
    app.post('/auth/logout', (req, res) => {
        res.clearCookie('session_token');
        res.status(200).json({ message: 'Logout realizado com sucesso.' });
    });
}

module.exports = {
    registerAuthRoutes,
    requireAuth,
    requireRole,
    parseCookies
};