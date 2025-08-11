// ===================================================================
// "Berço Web" - Monitor de Bebês via Navegador
// Versão Completa e Refatorada
// ===================================================================

document.addEventListener('DOMContentLoaded', () => {

    // --- 1. CONFIGURAÇÕES E VARIÁVEIS GLOBAIS ---

    // CONSTANTES DE CONTROLE (AJUSTE ESTES VALORES PARA CALIBRAR)
    const MOTION_THRESHOLD = 20; // Sensibilidade de movimento (menor = mais sensível)
    const CRY_THRESHOLD = 60;    // Sensibilidade de choro (menor = mais sensível)
    const NOTIFICATION_COOLDOWN = 10000; // 10 segundos de espera entre notificações do mesmo tipo

    // VARIÁVEIS DE ESTADO
    let localStream;
    let peerConnection;
    let dataChannel;
    let lastNotificationTimes = { movimento: 0, choro: 0 };
    let isInitiator = false;
    const room = window.location.hash || '#quarto-do-bebe'; // Sala de conexão baseada no URL

    // ELEMENTOS DO DOM
    const setupView = document.getElementById('setup-view');
    const cameraView = document.getElementById('camera-view');
    const monitorView = document.getElementById('monitor-view');
    const localVideo = document.getElementById('local-video');
    const remoteVideo = document.getElementById('remote-video');
    const cameraStatus = document.getElementById('camera-status');
    const notificationsDiv = document.getElementById('notifications');
    const btnCamera = document.getElementById('btn-camera');
    const btnMonitor = document.getElementById('btn-monitor');

    // --- 2. SERVIDOR DE SINALIZAÇÃO (A PONTE ENTRE OS DISPOSITIVOS) ---

    // !! IMPORTANTE !!
    // Você precisa de um servidor de sinalização rodando.
    // Substitua o URL abaixo pelo endereço do seu servidor (ex: do Glitch, Replit, etc.).
    const SIGNALING_SERVER_URL = 'https://seu-servidor-de-sinalizacao.glitch.me';
    const socket = io(SIGNALING_SERVER_URL);

    socket.on('connect', () => {
        console.log("Conectado ao servidor de sinalização!");
    });

    // --- 3. LÓGICA DE INTERFACE E INICIALIZAÇÃO ---

    function switchView(viewId) {
        document.querySelectorAll('.view').forEach(view => view.classList.remove('active'));
        document.getElementById(viewId).classList.add('active');
    }

    btnCamera.onclick = () => {
        switchView('camera-view');
        startMedia();
        socket.emit('create or join', room);
    };

    btnMonitor.onclick = () => {
        switchView('monitor-view');
        socket.emit('create or join', room);
    };

    async function startMedia() {
        try {
            localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
            localVideo.srcObject = localStream;
            cameraStatus.textContent = "Câmera ativa. Aguardando monitor...";
            initMotionDetection();
            initCryDetection();
        } catch (error) {
            console.error("Erro ao acessar mídia:", error);
            alert("Não foi possível acessar a câmera e o microfone. Verifique as permissões do navegador.");
        }
    }

    // Garante que a tela de setup seja a primeira a ser exibida.
    switchView('setup-view');

    // --- 4. LÓGICA DE DETECÇÃO (CLIENT-SIDE NA CÂMERA) ---

    function initMotionDetection() {
        const canvas = document.getElementById('motion-canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        let lastFrameData = null;

        localVideo.addEventListener('loadeddata', () => {
            canvas.width = localVideo.videoWidth / 4; // Processa em resolução menor para performance
            canvas.height = localVideo.videoHeight / 4;
            setInterval(detectMotion, 200); // Analisa 5x por segundo
        });

        function detectMotion() {
            ctx.drawImage(localVideo, 0, 0, canvas.width, canvas.height);
            const currentFrameData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

            if (lastFrameData) {
                let diff = 0;
                for (let i = 0; i < currentFrameData.length; i += 4) {
                    diff += Math.abs(currentFrameData[i] - lastFrameData[i]); // Compara apenas um canal de cor
                }
                if ((diff / currentFrameData.length) > MOTION_THRESHOLD) {
                    sendNotification("movimento");
                }
            }
            lastFrameData = currentFrameData;
        }
    }

    function initCryDetection() {
        const audioContext = new (window.AudioContext || window.webkitAudioContext)();
        const analyser = audioContext.createAnalyser();
        const source = audioContext.createMediaStreamSource(localStream);
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);

        setInterval(() => {
            analyser.getByteFrequencyData(dataArray);
            let sum = dataArray.reduce((a, b) => a + b, 0);
            const volume = sum / dataArray.length;

            if (volume > CRY_THRESHOLD) {
                sendNotification("choro");
            }
        }, 500); // Analisa a cada meio segundo
    }

    function sendNotification(type) {
        const now = Date.now();
        if (now - lastNotificationTimes[type] < NOTIFICATION_COOLDOWN) {
            return; // Evita spam de notificações do mesmo tipo
        }
        lastNotificationTimes[type] = now;
        console.log(`Enviando notificação: ${type}`);

        if (dataChannel && dataChannel.readyState === 'open') {
            dataChannel.send(JSON.stringify({ type: type, timestamp: now }));
        }
    }

    // --- 5. LÓGICA DE CONEXÃO WEB RTC ---

    function createPeerConnection() {
        try {
            const configuration = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
            peerConnection = new RTCPeerConnection(configuration);

            peerConnection.onicecandidate = event => {
                if (event.candidate) {
                    socket.emit('message', { type: 'candidate', candidate: event.candidate, room });
                }
            };

            peerConnection.ontrack = event => {
                remoteVideo.srcObject = event.streams[0];
            };

            if (isInitiator) {
                dataChannel = peerConnection.createDataChannel('notifications');
                setupDataChannelListeners();
            } else {
                peerConnection.ondatachannel = event => {
                    dataChannel = event.channel;
                    setupDataChannelListeners();
                };
            }

            if (localStream) {
                localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
            }

        } catch (e) {
            console.error('Falha ao criar PeerConnection:', e);
        }
    }

    function setupDataChannelListeners() {
        dataChannel.onopen = () => {
            console.log('Canal de dados aberto!');
            cameraStatus.textContent = "Conectado e monitorando!";
        };
        dataChannel.onclose = () => { 
            console.log('Canal de dados fechado!');
            cameraStatus.textContent = "Conexão perdida. Aguardando monitor...";
        };
        dataChannel.onmessage = event => {
            // Remove a mensagem "Aguardando eventos..." se for a primeira notificação
            const noAlertsMsg = document.querySelector('.no-alerts');
            if (noAlertsMsg) noAlertsMsg.remove();
            
            const msg = JSON.parse(event.data);
            const newAlert = document.createElement('div');
            newAlert.className = 'alert';
            
            const icon = msg.type === 'movimento' ? '⚠️' : '😭';
            const text = msg.type.charAt(0).toUpperCase() + msg.type.slice(1);
            newAlert.innerHTML = `${icon} ${text} detectado às ${new Date(msg.timestamp).toLocaleTimeString()}`;
            
            notificationsDiv.prepend(newAlert);
            new Audio('https://actions.google.com/sounds/v1/alarms/alarm_clock.ogg').play().catch(e => console.warn("Auto-play de áudio bloqueado pelo navegador."));
        };
    }

    // --- 6. MANIPULAÇÃO DE MENSAGENS DE SINALIZAÇÃO (VIA SOCKET.IO) ---

    socket.on('created', room => {
        console.log('Sala criada: ' + room);
        isInitiator = true;
    });

    socket.on('joined', room => {
        console.log('Entrou na sala: ' + room);
        // Quando o monitor entra, ele avisa para a câmera que está pronto para conectar
        socket.emit('ready', room);
    });

    socket.on('full', room => {
        alert('A sala ' + room + ' já está cheia (só permite 2 participantes).');
        window.location.hash = ''; // Limpa o hash para evitar re-conexão
        window.location.reload();
    });

    socket.on('ready', () => {
        if (isInitiator && localStream) {
            console.log('Outro peer está pronto. Criando conexão...');
            createPeerConnection();
            peerConnection.createOffer()
                .then(offer => peerConnection.setLocalDescription(offer))
                .then(() => {
                    socket.emit('message', { type: 'offer', offer: peerConnection.localDescription, room });
                });
        }
    });

    socket.on('message', message => {
        if (!peerConnection) createPeerConnection();

        if (message.type === 'offer') {
            peerConnection.setRemoteDescription(new RTCSessionDescription(message.offer))
                .then(() => peerConnection.createAnswer())
                .then(answer => peerConnection.setLocalDescription(answer))
                .then(() => {
                    socket.emit('message', { type: 'answer', answer: peerConnection.localDescription, room });
                });
        } else if (message.type === 'answer') {
            peerConnection.setRemoteDescription(new RTCSessionDescription(message.answer));
        } else if (message.type === 'candidate') {
            peerConnection.addIceCandidate(new RTCIceCandidate(message.candidate));
        }
    });

});