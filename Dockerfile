FROM node:20-alpine

WORKDIR /usr/src/app

# Copia os manifestos primeiro para aproveitar o cache de camadas do Docker
COPY package*.json ./
RUN npm install --omit=dev

# Copia o restante do código da aplicação
COPY . .

EXPOSE 8080

CMD ["node", "server.js"]
