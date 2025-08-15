const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');
const uaParser = require('ua-parser-js');

const app = express();
app.use(express.json());
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

const logFilePath = path.join(__dirname, 'requests.log');
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let customResponses = {};

function broadcast(data) {
    wss.clients.forEach(client => {
        if (client.readyState === client.OPEN) {
            client.send(JSON.stringify(data));
        }
    });
}

function broadcastResponsesList() {
    broadcast({
        type: 'update_responses',
        payload: customResponses
    });
}

wss.on('connection', ws => {
    console.log('✅ User connected to monitoring panel');
    ws.send(JSON.stringify({ type: 'update_responses', payload: customResponses }));

    ws.on('message', message => {
        try {
            const { type, payload } = JSON.parse(message);
            const key = `${payload.method}:${payload.path}`;

            if (type === 'add_response') {
                console.log(`➕ Adding custom response for [${key}]`);
                customResponses[key] = {
                    statusCode: payload.statusCode,
                    body: payload.body
                };
            } else if (type === 'remove_response') {
                console.log(`➖ Removing custom response for [${key}]`);
                delete customResponses[key];
            }
            broadcastResponsesList();
        } catch (error) {
            console.error("Failed to process message from client:", error);
        }
    });

    ws.on('close', () => console.log('❌ User disconnected'));
});

const IGNORED_PATHS = ['/favicon.ico', '/robots.txt'];

app.all('*', async (req, res) => {

    if (IGNORED_PATHS.includes(req.path) || req.path.startsWith('/.well-known/')) {
        console.log(`[IGNORED] ${req.path}`);
        return res.status(204).send(); // Отправляем пустой ответ и прекращаем обработку
    }

    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

    let geolocation = { status: "local_or_failed" };
    try {
        if (ip && !['127.0.0.1', '::1'].includes(ip)) {
            const geoResponse = await fetch(`http://ip-api.com/json/${ip}`);
            geolocation = await geoResponse.json();
        }
    } catch (error) {
        console.error("Failed to get geolocation:", error.message);
    }

    const logData = {
        requestTime: new Date().toISOString(),
        method: req.method,
        path: req.path,
        client: {
            ip: ip,
            geolocation: geolocation,
            userAgentRaw: req.headers['user-agent'],
            userAgentParsed: uaParser(req.headers['user-agent']),
            origin: req.headers['origin'] || 'Not specified',
            referer: req.headers['referer'] || 'Not specified'
        },
        request: {
            headers: req.headers,
            body: req.body,
            query: req.query
        },
        response: {
            type: 'default',
            statusCode: 200
        }
    };

    const responseKey = `${req.method}:${req.path}`;
    if (customResponses[responseKey]) {
        const customResponse = customResponses[responseKey];
        console.log(`↳ Matched custom response for [${responseKey}]`);

        logData.response.type = 'custom';
        logData.response.statusCode = customResponse.statusCode;
        logData.response.body = customResponse.body;

        fs.appendFile(logFilePath, `${JSON.stringify(logData)}\n`, (err) => {
            if (err) console.error('Failed to record log:', err);
        });
        broadcast({ type: 'log', payload: logData });

        return res.status(customResponse.statusCode).json(customResponse.body);
    }

    const logEntry = `${JSON.stringify(logData)}\n`;

    fs.appendFile(logFilePath, logEntry, (err) => {
        if (err) console.error('Failed to record log:', err);
    });

    console.log(`[${logData.method}] ${logData.path} from ${logData.client.ip} - Log send to panel`);
    broadcast({ type: 'log', payload: logData });

    res.status(200).json({ message: "success" });
});

const PORT = 4000;
server.listen(PORT, () => {
    console.log(`🚀 Mock-server run at http://localhost:${PORT}`);
    console.log(`👀 Monitoring panel available at http://localhost:${PORT}`);
    console.log(`📝 Logs record at: ${logFilePath}`);
});
