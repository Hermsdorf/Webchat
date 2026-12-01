document.addEventListener('DOMContentLoaded', async () => {
    const googleBtn = document.getElementById('google-login-btn');
    const messageP = document.getElementById('auth-message');

    // Exibe erro caso o callback OAuth2 tenha falhado
    const params = new URLSearchParams(window.location.search);
    if (params.get('error')) {
        messageP.textContent = `Falha na autenticação: ${params.get('error')}`;
        messageP.style.color = 'red';
    }

    // Se já houver sessão válida, redireciona direto para o lobby
    try {
        const res = await fetch('/api/me');
        if (res.ok) {
            window.location.href = '/lobby.html';
            return;
        }
    } catch { /* sem sessão */ }

    googleBtn.addEventListener('click', () => {
        window.location.href = '/auth/google';
    });
});