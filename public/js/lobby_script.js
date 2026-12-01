async function ensureUserRSAKeys(hasPublicKeyOnServer) {
    const existingPrivateKey = localStorage.getItem('privateKey');
    if (existingPrivateKey && hasPublicKeyOnServer) return;

    const keyPair = await window.crypto.subtle.generateKey(
        {
            name: 'RSA-OAEP',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
        },
        true,
        ['encrypt', 'decrypt']
    );

    const publicKeyJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const privateKeyJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);

    localStorage.setItem('privateKey', JSON.stringify(privateKeyJwk));

    await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicKey: JSON.stringify(publicKeyJwk) })
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    const createRoomBtn = document.getElementById('create-room');
    const roomNameInput = document.getElementById('room-name');
    const roomList = document.getElementById('rooms-list');
    const roomCountSpan = document.getElementById('rooms-count');
    const logoutBtn = document.getElementById('logout');
    const updateNicknameBtn = document.getElementById('update-nickname');
    const newNicknameInput = document.getElementById('new-nickname');

    // 1. Verifica sessão no backend (cookie HttpOnly)
    const meRes = await fetch('/api/me');
    if (!meRes.ok) {
        window.location.href = '/index.html';
        return;
    }
    const currentUser = await meRes.json();

    // 2. Garante geração e registro da chave pública RSA
    await ensureUserRSAKeys(currentUser.has_public_key);

    document.getElementById('sidebar-title').textContent = `Bem-vindo, ${currentUser.nick}`;
    document.getElementById('nickname-display').textContent = currentUser.nick;
    document.getElementById('user-id-display').textContent = `${currentUser.id} (${currentUser.role})`;

    // Oculta criação de sala na UI se for apenas 'user' (o servidor também valida!)
    if (!['moderator', 'admin'].includes(currentUser.role)) {
        roomNameInput.disabled = true;
        createRoomBtn.disabled = true;
        createRoomBtn.title = 'Requer papel moderator ou admin';
    }

    // 3. Conexão WebSocket (cookie HttpOnly enviado automaticamente)
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${protocol}://${window.location.host}`);

    createRoomBtn.addEventListener('click', async (event) => {
        event.preventDefault();
        const roomName = roomNameInput.value.trim();
        if (!roomName) return;

        try {
            const response = await fetch('/api/rooms', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nome: roomName })
            });

            const data = await response.json();

            if (!response.ok) {
                alert(data.message || 'Não foi possível criar a sala.');
                return;
            }

            sessionStorage.setItem('nomeSala', data.sala.nome);
            window.location.href = '/chat.html';
        } catch (err) {
            console.error('Erro ao criar sala:', err);
            alert('Erro de comunicação com o servidor.');
        }
    });

    updateNicknameBtn.addEventListener('click', (event) => {
        event.preventDefault();
        const newNickname = newNicknameInput.value.trim();
        if (newNickname) {
            socket.send(JSON.stringify({ type: 'atualizarNickname', novoNickname: newNickname }));
        }
    });

    socket.onmessage = (event) => {
        const data = JSON.parse(event.data);

        switch (data.type) {
            case 'listaDeSalasAtualizada':
                renderRoomList(data.salas);
                break;

            case 'salaCriadaComSucesso':
                sessionStorage.setItem('nomeSala', data.sala.nome);
                window.location.href = '/chat.html';
                break;

            case 'nicknameAtualizado':
                if (data.userId === currentUser.id) {
                    currentUser.nick = data.novoNickname;
                    document.getElementById('nickname-display').textContent = data.novoNickname;
                    document.getElementById('sidebar-title').textContent = `Bem-vindo, ${data.novoNickname}`;
                }
                break;

            case 'erro':
                alert(data.message);
                break;
        }
    };

    function renderRoomList(salas) {
        roomList.innerHTML = '';
        roomCountSpan.textContent = salas.length;

        if (salas.length === 0) {
            roomList.innerHTML = '<li>Nenhuma sala disponível.</li>';
            return;
        }

        salas.forEach(sala => {
            const newRoomItem = document.createElement('li');
            newRoomItem.classList.add('room-item');

            const roomInfoDiv = document.createElement('div');
            roomInfoDiv.classList.add('room-info');

            const nameSpan = document.createElement('span');
            nameSpan.textContent = sala.nome;
            nameSpan.classList.add('room-name-display');
            roomInfoDiv.appendChild(nameSpan);

            const joinButton = document.createElement('button');
            joinButton.textContent = 'ENTRAR';
            joinButton.classList.add('join-room-btn');
            joinButton.addEventListener('click', () => {
                sessionStorage.setItem('nomeSala', sala.nome);
                window.location.href = '/chat.html';
            });

            newRoomItem.appendChild(roomInfoDiv);
            newRoomItem.appendChild(joinButton);

            // Botão exclusivo de admin (RBAC)
            if (currentUser.role === 'admin') {
                const deleteBtn = document.createElement('button');
                deleteBtn.textContent = 'DELETAR';
                deleteBtn.addEventListener('click', async () => {
                    await fetch(`/api/rooms/${sala.id}`, { method: 'DELETE' });
                });
                newRoomItem.appendChild(deleteBtn);
            }

            roomList.appendChild(newRoomItem);
        });
    }

    if (logoutBtn) {
        logoutBtn.addEventListener('click', async (event) => {
            event.preventDefault();
            await fetch('/auth/logout', { method: 'POST' });
            sessionStorage.clear();
            window.location.href = '/index.html';
        });
    }
});