const admin = require('firebase-admin');
const express = require('express');
const crypto = require('crypto');

// ============================================
// 🔥 FIREBASE ADMIN INIT
// ============================================
if (!admin.apps.length) {
    const serviceAccount = {
        type: "service_account",
        project_id: process.env.FIREBASE_PROJECT_ID,
        private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
        private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
        client_email: process.env.FIREBASE_CLIENT_EMAIL,
        client_id: process.env.FIREBASE_CLIENT_ID,
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
        client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/${encodeURIComponent(process.env.FIREBASE_CLIENT_EMAIL)}`
    };

    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        databaseURL: process.env.FIREBASE_DATABASE_URL
    });
}

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================
// 📦 IN-MEMORY STORE
// ============================================
const pendingCalls = new Map();
const iceCandidates = new Map();

// ============================================
// 🔧 MIDDLEWARE
// ============================================
app.use(express.json());
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(200).end();
    next();
});

// ============================================
// 🏠 HEALTH CHECK
// ============================================
app.get('/', (req, res) => {
    res.json({ status: '✅ Connectly Server is running!', timestamp: new Date().toISOString() });
});

// ============================================
// 📞 CALL OFFER - FIXED (Single Source of Truth)
// ============================================
app.post('/call/offer', async (req, res) => {
    try {
        const { receiverUid, callerUid, callerName, offer, roomId } = req.body;
        
        if (!receiverUid || !callerUid || !offer || !roomId) {
            return res.status(400).json({ success: false, error: 'Missing fields' });
        }

        console.log('📞 Offer received from:', callerName, 'to:', receiverUid, 'room:', roomId);

        // 🔥 Store in memory
        pendingCalls.set(roomId, {
            callerUid,
            callerName: callerName || 'User',
            offer: offer,
            receiverUid: receiverUid,
            timestamp: Date.now(),
            status: 'pending'
        });

        // 🔥 Auto-cleanup after 5 minutes
        setTimeout(() => {
            pendingCalls.delete(roomId);
            iceCandidates.forEach((_, key) => {
                if (key.includes(roomId)) iceCandidates.delete(key);
            });
            console.log('🗑️ Cleaned up call:', roomId);
        }, 5 * 60 * 1000);

        // 🔥 Send FCM notification to receiver
        const tokenSnap = await admin.database().ref(`/users/${receiverUid}/fcmToken`).once('value');
        const fcmToken = tokenSnap.val();

        if (fcmToken) {
            const payload = {
                token: fcmToken,
                notification: {
                    title: `📞 ${callerName || 'Someone'} is calling`,
                    body: 'Tap to answer'
                },
                data: {
                    type: 'call',
                    callerUid: callerUid,
                    roomId: roomId,
                    callerName: callerName || 'User',
                    offer: JSON.stringify(offer)
                },
                android: {
                    priority: 'high',
                    notification: {
                        channelId: 'calls',
                        sound: 'default',
                        priority: 'high',
                        vibrate: [200, 100, 200, 100, 200],
                        color: '#6c63ff'
                    }
                },
                webpush: {
                    headers: { Urgency: 'high' },
                    notification: {
                        requireInteraction: true,
                        vibrate: [200, 100, 200, 100, 200],
                        actions: [
                            { action: 'answer', title: '📞 Answer' },
                            { action: 'reject', title: '📴 Reject' }
                        ]
                    }
                }
            };

            await admin.messaging().send(payload);
            console.log('📨 Call notification sent to:', receiverUid);
        } else {
            console.log('⚠️ No FCM token for:', receiverUid);
        }

        return res.status(200).json({ success: true, roomId: roomId });

    } catch (error) {
        console.error('❌ Offer error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 📥 Get Offer
// ============================================
app.get('/call/offer/:roomId', async (req, res) => {
    try {
        const { roomId } = req.params;
        const callData = pendingCalls.get(roomId);
        
        if (!callData) {
            return res.status(404).json({ success: false, error: 'No pending call found' });
        }
        
        return res.status(200).json({ success: true, data: callData });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 📞 Answer Call
// ============================================
app.post('/call/answer', async (req, res) => {
    try {
        const { roomId, callerUid, answer, receiverUid } = req.body;
        
        if (!roomId || !callerUid || !answer) {
            return res.status(400).json({ success: false, error: 'Missing fields' });
        }

        console.log('📞 Answer received for room:', roomId);

        // 🔥 Store answer in memory
        pendingCalls.set(roomId + '_answer', { 
            answer, 
            timestamp: Date.now(),
            receiverUid: receiverUid 
        });

        // 🔥 Send answer notification to caller
        const tokenSnap = await admin.database().ref(`/users/${callerUid}/fcmToken`).once('value');
        const fcmToken = tokenSnap.val();

        if (fcmToken) {
            const payload = {
                token: fcmToken,
                notification: {
                    title: '📞 Call answered',
                    body: 'Call connected!'
                },
                data: {
                    type: 'call_answered',
                    roomId: roomId,
                    receiverUid: receiverUid || '',
                    answer: JSON.stringify(answer)
                },
                android: {
                    priority: 'high',
                    notification: {
                        channelId: 'calls',
                        priority: 'high'
                    }
                },
                webpush: {
                    headers: { Urgency: 'high' }
                }
            };

            await admin.messaging().send(payload);
            console.log('📨 Answer notification sent to caller');
        }

        return res.status(200).json({ success: true });

    } catch (error) {
        console.error('❌ Answer error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 📥 Get Answer
// ============================================
app.get('/call/answer/:roomId', async (req, res) => {
    try {
        const { roomId } = req.params;
        const answerData = pendingCalls.get(roomId + '_answer');
        
        if (!answerData) {
            return res.status(404).json({ success: false, error: 'No answer found' });
        }
        
        return res.status(200).json({ success: true, answer: answerData.answer });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 🔥 ICE Candidate Exchange
// ============================================
app.post('/call/ice', async (req, res) => {
    try {
        const { roomId, userId, candidate } = req.body;
        
        if (!roomId || !userId || !candidate) {
            return res.status(400).json({ success: false, error: 'Missing fields' });
        }

        const key = roomId + '_' + userId;
        if (!iceCandidates.has(key)) {
            iceCandidates.set(key, []);
        }
        iceCandidates.get(key).push(candidate);

        // 🔥 Forward ICE to other peer via FCM
        const parts = roomId.split('_');
        const receiverUid = parts[1] === userId ? parts[2] : parts[1];
        const tokenSnap = await admin.database().ref(`/users/${receiverUid}/fcmToken`).once('value');
        const fcmToken = tokenSnap.val();

        if (fcmToken) {
            await admin.messaging().send({
                token: fcmToken,
                data: {
                    type: 'ice_candidate',
                    roomId: roomId,
                    candidate: JSON.stringify(candidate),
                    userId: userId
                },
                android: { priority: 'high' },
                webpush: { headers: { Urgency: 'high' } }
            });
            console.log('🔄 ICE forwarded to:', receiverUid);
        }

        return res.status(200).json({ success: true });

    } catch (error) {
        console.error('❌ ICE error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 📥 Get ICE Candidates
// ============================================
app.get('/call/ice/:roomId/:userId', async (req, res) => {
    try {
        const { roomId, userId } = req.params;
        const key = roomId + '_' + userId;
        const candidates = iceCandidates.get(key) || [];
        return res.status(200).json({ success: true, candidates });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 🗑️ Cleanup Call
// ============================================
app.post('/call/end', async (req, res) => {
    try {
        const { roomId } = req.body;
        
        if (roomId) {
            pendingCalls.delete(roomId);
            pendingCalls.delete(roomId + '_answer');
            iceCandidates.forEach((_, key) => {
                if (key.includes(roomId)) iceCandidates.delete(key);
            });
            console.log('🗑️ Call ended:', roomId);
        }
        
        return res.status(200).json({ success: true });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 🔔 SEND NOTIFICATION
// ============================================
app.post('/send-notification', async (req, res) => {
    try {
        const { receiverUid, senderName, message, type, roomId } = req.body;
        
        if (!receiverUid || !senderName || !message) {
            return res.status(400).json({ success: false, error: 'Missing fields' });
        }

        const tokenSnap = await admin.database().ref(`/users/${receiverUid}/fcmToken`).once('value');
        const fcmToken = tokenSnap.val();

        if (!fcmToken) {
            return res.status(404).json({ success: false, error: 'No FCM token found' });
        }

        const payload = {
            token: fcmToken,
            notification: {
                title: `📱 ${senderName}`,
                body: message.length > 100 ? message.substring(0, 100) + '...' : message
            },
            data: {
                type: type || 'chat',
                senderName: senderName,
                receiverUid: receiverUid,
                roomId: roomId || ''
            },
            android: {
                priority: 'high',
                notification: {
                    channelId: 'messages',
                    sound: 'default'
                }
            },
            webpush: {
                headers: { Urgency: 'high' },
                notification: {
                    requireInteraction: true,
                    vibrate: [200, 100, 200]
                }
            }
        };

        await admin.messaging().send(payload);
        console.log('📨 Notification sent to:', receiverUid);

        return res.status(200).json({ success: true });

    } catch (error) {
        console.error('❌ Notification error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 📞 SEND MISSED CALL
// ============================================
app.post('/send-missed-call', async (req, res) => {
    try {
        const { receiverUid, callerName, callerUid } = req.body;
        
        if (!receiverUid || !callerName) {
            return res.status(400).json({ success: false, error: 'Missing fields' });
        }

        const tokenSnap = await admin.database().ref(`/users/${receiverUid}/fcmToken`).once('value');
        const fcmToken = tokenSnap.val();

        if (!fcmToken) {
            return res.status(404).json({ success: false, error: 'No FCM token found' });
        }

        await admin.messaging().send({
            token: fcmToken,
            notification: {
                title: `📞 Missed Call from ${callerName}`,
                body: 'Tap to see missed calls'
            },
            data: {
                type: 'missed_call',
                callerUid: callerUid || 'unknown',
                callerName: callerName
            },
            android: {
                priority: 'high',
                notification: {
                    channelId: 'calls',
                    sound: 'default'
                }
            },
            webpush: {
                headers: { Urgency: 'high' },
                notification: {
                    requireInteraction: true,
                    vibrate: [200, 100, 200, 100, 200]
                }
            }
        });

        console.log('📞 Missed call notification sent to:', receiverUid);
        return res.status(200).json({ success: true });

    } catch (error) {
        console.error('❌ Missed call error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 🗑️ CLOUDINARY DELETE
// ============================================
async function deleteCloudinaryFile(fileUrl) {
    try {
        if (!fileUrl) return;

        const parts = fileUrl.split('/');
        const uploadIndex = parts.indexOf('upload');
        if (uploadIndex === -1) {
            console.log('⚠️ Not a Cloudinary URL:', fileUrl);
            return;
        }

        const fileName = parts[parts.length - 1];
        const publicId = fileName.split('.')[0];
        const folderParts = parts.slice(uploadIndex + 2, parts.length - 1);
        const fullPublicId = folderParts.length > 0 ? folderParts.join('/') + '/' + publicId : publicId;

        const cloudName = process.env.CLOUDINARY_CLOUD_NAME || 'dn5emuyc1';
        const apiKey = process.env.CLOUDINARY_API_KEY;
        const apiSecret = process.env.CLOUDINARY_API_SECRET;

        if (!apiKey || !apiSecret) {
            console.log('⚠️ Cloudinary API keys not set, skipping delete');
            return;
        }

        const timestamp = Math.floor(Date.now() / 1000);
        const signature = crypto
            .createHash('sha1')
            .update(`public_id=${fullPublicId}&timestamp=${timestamp}${apiSecret}`)
            .digest('hex');

        const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                public_id: fullPublicId,
                signature: signature,
                api_key: apiKey,
                timestamp: timestamp
            })
        });

        const data = await response.json();
        if (data.result === 'ok') {
            console.log(`🗑️ Cloudinary file deleted: ${fullPublicId}`);
        } else {
            console.log(`⚠️ Cloudinary delete result:`, data);
        }
        return data;

    } catch (err) {
        console.error('❌ Cloudinary delete error:', err);
    }
}

// ============================================
// 🗑️ AUTO-CLEANUP
// ============================================
async function autoCleanup() {
    try {
        const now = Date.now();
        const sevenDaysAgo = now - (7 * 24 * 60 * 60 * 1000);
        const fortyEightHoursAgo = now - (48 * 60 * 60 * 1000);

        const snap = await admin.database().ref('messages').once('value');
        const allMessages = snap.val() || {};

        for (const roomId of Object.keys(allMessages)) {
            const room = allMessages[roomId];
            for (const msgId of Object.keys(room)) {
                const msg = room[msgId];
                if (!msg.timestamp) continue;

                if (msg.type === 'file' && msg.timestamp < fortyEightHoursAgo) {
                    if (msg.fileURL) {
                        await deleteCloudinaryFile(msg.fileURL);
                    }
                    await admin.database().ref(`messages/${roomId}/${msgId}`).remove();
                    console.log(`🗑️ Deleted old file: ${msgId}`);
                } else if (msg.type === 'text' && msg.timestamp < sevenDaysAgo) {
                    await admin.database().ref(`messages/${roomId}/${msgId}`).remove();
                    console.log(`🗑️ Deleted old message: ${msgId}`);
                }
            }
        }
    } catch (err) {
        console.error('❌ Auto-cleanup error:', err);
    }
}

autoCleanup();
setInterval(autoCleanup, 60 * 60 * 1000);

// ============================================
// 🚀 START SERVER
// ============================================
app.listen(PORT, () => {
    console.log(`✅ Server running on port ${PORT}`);
    console.log(`🗑️ Auto-cleanup: Files 48hrs, Messages 7days`);
    console.log(`📞 Signaling endpoints active`);
    console.log(`📡 Memory store: ${pendingCalls.size} pending calls`);
});