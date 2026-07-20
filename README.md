# WebChat — Chat onine Criptografado em Tempo Real

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![WebSockets](https://img.shields.io/badge/WebSockets-Real--Time-010101?style=for-the-badge&logo=socketdotio&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-316192?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Security](https://img.shields.io/badge/Crypto-RSA--OAEP%20%7C%20AES--GCM-red?style=for-the-badge)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API)
[![Status](https://img.shields.io/badge/Status-Conclu%C3%ADdo-success?style=for-the-badge)](https://github.com/Hermsdorf/Webchat)

---

## Sobre o Projeto

O **WebChat** é uma aplicação *full-stack* de mensagens em tempo real com segurança na camada de aplicação e privacidade no tráfego de dados. O projeto explora conceitos de comunicação bidirecional e criptografia no navegador via **Web Crypto API**, garantindo que as mensagens trafeguem cifradas através da rede.

Este projeto foi desenvolvido como **trabalho final da disciplina de Redes de Computadores**, unindo os fundamentos teóricos de protocolos de transporte e aplicação (TCP/WebSockets) com práticas modernas de desenvolvimento de software e segurança da informação.

---

## Arquitetura de Criptografia Híbrida

A segurança da comunicação é estruturada em um modelo híbrido, combinando criptografia assimétrica (para distribuição segura de chaves) e criptografia simétrica (para velocidade no tráfego das mensagens):

```mermaid
sequenceDiagram
    autonumber
    actor A as Cliente A
    participant DB as Node.js & DB
    actor B as Cliente B

    Note over A,B: 1. Cadastro de Chaves<br/>(Assimétrica RSA)
    A->>DB: Chave Pública de A
    B->>DB: Chave Pública de B

    Note over A,B: 2. Sincronização do Segredo<br/>(Simétrica AES)
    DB-->>A: room_key cifrada
    Note left of A: A decifra com Chave<br/>Privada local
    DB-->>B: room_key cifrada
    Note right of B: B decifra com Chave<br/>Privada local

    Note over A,B: 3. Mensagem em Tempo Real<br/>(WebSocket)
    A->>DB: Payload AES-GCM + IV
    DB->>B: Payload AES-GCM + IV
```

### 1. Cadastro e Geração de Chaves (Assimétrica)
* No momento de cadastro, o navegador gera localmente um par de chaves **RSA-OAEP (2048-bit)** utilizando o standard nativo `window.crypto.subtle`.
* A **Chave Pública** é enviada ao servidor e persistida no banco de dados **PostgreSQL**.
* A **Chave Privada** permanece isolada no dispositivo do usuário (via `localStorage`), não sendo enviada na rede em nenhum momento.

### 2. Entrada na Sala e Distribuição de Segredo (Simétrica)
* Cada sala possui um identificador criptográfico único (`room_key`).
* Ao solicitar entrada em uma sala, o servidor encapsula essa `room_key` utilizando a Chave Pública RSA do cliente requisitante e entrega o payload cifrado.
* O navegador utiliza sua Chave Privada local para decodificar o segredo e importa a chave resultante para o algoritmo simétrico **AES-GCM**.

### 3. Comunicação em Tempo Real
* Toda mensagem digitada é cifrada localmente em **AES-GCM (256-bit)** antes do envio, acompanhada de um Vetor de Inicialização (IV) criptograficamente aleatório de 12 bytes gerado a cada pacote.
* O servidor Node.js atua como roteador da mensagem cifrada. Qualquer interceptação de pacotes na rede (sniffing) revelará apenas *blobs* binários codificados em Base64, ilegíveis sem o segredo da sessão.

---

## Decisões de Arquitetura & Trade-offs

Como engenharia de software envolve escolhas de escopo e compromissos técnicos (*trade-offs*), esta seção documenta as decisões arquiteturais do projeto e os caminhos de evolução para um ambiente corporativo:

* **Gerenciamento de Chaves da Sala (MVP vs. E2EE Puro):**  
  No escopo atual, para simplificar o gerenciamento de estado e a persistência de salas em um servidor centralizado, a `room_key` é gerada pelo Node.js e armazenada no PostgreSQL. Em uma arquitetura de *Criptografia de Ponta a Ponta (E2EE) Pura* (como Signal ou WhatsApp), o servidor deve ser matematicamente incapaz de conhecer o segredo simétrico. 
  

* **Armazenamento de Chaves no Cliente (`localStorage` vs. IndexedDB):**  
  A Chave Privada do usuário é preservada via `localStorage` pela ergonomia de implementação. Em cenários reais, o `localStorage` pode ser exposto a ataques de *Cross-Site Scripting* (XSS).
* **Escalabilidade Horizontal de WebSockets (Stateful vs. Pub/Sub):**  
  A lista de clientes conectados e o roteamento em tempo real são mantidos em memória na instância do processo (`wss.clients`). Isso atende com alta performance a uma instância única. 

 * **Trabalhos Futuros:** Transição para o E2EE puro através da migração do *handshake* inicial para o protocolo Diffie-Hellman (ECDH) ponto a ponto — limitando o servidor ao papel de *signaling server* —, blindagem das chaves no navegador via **IndexedDB** (`non-exportable`) ou **WebAuthn/Passkeys** em hardware (TPM/Secure Enclave). Integração do **Redis Pub/Sub** para a sincronização de mensagens entre múltiplas instâncias Node.js, visando a escalabilidade horizontal em clusters com *Load Balancer*.
---

## Tecnologias e Dependências

* **Back-End & REST API:** Node.js + Express.js
* **Tempo Real:** WebSockets puro via biblioteca `ws`
* **Banco de Dados:** PostgreSQL (gerenciamento de conexões assíncronas com `pg.Pool`)
* **Segurança & Autenticação:** `bcrypt` (Salt Rounds 10), `jsonwebtoken` (JWT com tempo de expiração) e `dotenv` (gestão segura de credenciais em ambiente)
* **Criptografia no Cliente:** Web Crypto API nativa do navegador (RSA-OAEP / AES-GCM)
* **Gestão de Processos:** PM2 (produção)

---

## Estrutura do Repositório

```text
├── database/
│   └── schema.sql            # Script DDL para criação das tabelas (usuarios e salas)
├── public/                   
│   ├── css/                  # Estilos (home.css, lobby.css, chat.css)
│   ├── js/
│   │   ├── home_script.js    # Geração de chaves RSA, registro e login via Fetch API
│   │   ├── lobby_script.js   # Listagem de salas em tempo real, atualização de nick e sockets
│   │   └── chat_script.js    # Motor de decifragem AES e encriptação das mensagens
│   ├── index.html            # Tela de autenticação e cadastro
│   ├── lobby.html            # Hall principal e criação de salas
│   └── chat.html             # Interface do chat em tempo real
├── server.js                 # Servidor principal Node.js (Express + WebSocketServer + Auth)
├── package.json              # Dependências e scripts da aplicação
└── README.md                 
```

---

## Como Instalar e Executar

### Pré-requisitos
* Node.js (v18+ recomendado)
* PostgreSQL rodando localmente ou em servidor remoto
* NPM ou Yarn

### 1. Clonar o Repositório e Instalar Dependências
```bash
git clone [https://github.com/Hermsdorf/Webchat.git](https://github.com/Hermsdorf/Webchat.git)
cd Webchat
npm install
```

### 2. Configurar o Banco de Dados e Variáveis de Ambiente
Conecte-se ao seu serviço PostgreSQL e execute o script SQL de criação de estrutura:
```bash
psql -U postgres -d meuchat -f database/schema.sql
```

Na raiz do projeto, crie um arquivo **`.env`** (este arquivo é ignorado pelo Git por segurança) e adicione as suas variáveis de ambiente:
```env
DB_USER=postgres
DB_HOST=localhost
DB_NAME=meuchat
DB_PASSWORD=sua_senha_do_banco
DB_PORT=5432
JWT_SECRET=sua_chave_secreta_jwt_aqui
PORT=3000
```
*(Certifique-se de carregar o `dotenv` no topo do `server.js` com `require('dotenv').config();` para ler estas variáveis via `process.env`).*

### 3. Executar o Servidor

**Modo Desenvolvimento (Node.js nativo):**
```bash
node server.js
```
Acesse a aplicação no navegador via `http://localhost:3000`.

**Modo Produção (Em segundo plano com PM2):**
```bash
# Instalar PM2 globalmente (se não possuir)
sudo npm install -g pm2

# Iniciar o servidor
pm2 start server.js --name "chat-server"

# Comandos úteis de monitoramento
pm2 logs chat-server      # Visualizar logs em tempo real
pm2 status                # Verificar status do processo
pm2 restart chat-server   # Reiniciar a aplicação
```

---

## 👨Autor

**Abner Franco Hermsdolf**  
* Universidade Federal de Juiz de Fora (UFJF)  
* [GitHub](https://github.com/Hermsdorf)

---
*Este projeto foi desenvolvido como **trabalho final da disciplina de Redes de Computadores** e compõe meu portfólio pessoal de Engenharia de Software e Desenvolvimento Full-Stack, demonstrando o domínio prático em protocolos de comunicação em tempo real (WebSockets), modelagem de dados relacional e criptografia aplicada na web.*
