const admin = require('firebase-admin');

// ============================================
// 🔥 FIREBASE ADMIN INIT
// ============================================
if (!admin.apps.length) {
    try {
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

        console.log('✅ Firebase Admin initialized');
    } catch (error) {
        console.error('❌ Firebase Admin init error:', error);
    }
}

// ============================================
// 📞 EXPRESS SERVER
// ============================================
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// ✅ CORS
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(200).end();
    next();
});

// ✅ Health Check
app.get('/', (req, res) => {
    res.json({ status: '✅ Connectly Server is running!', timestamp: new Date().toISOString() });
});

// ============================================
// 🔔 SEND NOTIFICATION
// ============================================
app.post('/send-notification', async (req, res) => {
    try {
        const { receiverUid, senderName, message } = req.body;
        if (!receiverUid || !senderName || !message) {
            return res.status(400).json({ success: false, error: 'Missing fields' });
        }

        const tokenSnap = await admin.database().ref(`/users/${receiverUid}/fcmToken`).once('value');
        const fcmToken = tokenSnap.val();

        if (!fcmToken) {
            return res.status(404).json({ success: false, error: 'No FCM token found' });
        }

        const payload = {
            notification: {
                title: `📱 ${senderName}`,
                body: message.length > 100 ? message.substring(0, 100) + '...' : message,
                icon: '/icon.svg',
                badge: '/icon.svg'
            },
            data: { type: 'chat', senderName },
            token: fcmToken,
            android: { priority: 'high' },
            webpush: { headers: { Urgency: 'high' } }
        };

        const response = await admin.messaging().send(payload);
        return res.status(200).json({ success: true, messageId: response });

    } catch (error) {
        console.error('❌ Error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 📞 SEND MISSED CALL NOTIFICATION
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

        const payload = {
            notification: {
                title: `📞 Missed Call from ${callerName}`,
                body: 'Tap to see missed calls',
                icon: '/icon.svg',
                badge: '/icon.svg'
            },
            data: { type: 'missed_call', callerUid: callerUid || 'unknown', callerName },
            token: fcmToken,
            android: { priority: 'high' },
            webpush: { headers: { Urgency: 'high' } }
        };

        const response = await admin.messaging().send(payload);
        return res.status(200).json({ success: true, messageId: response });

    } catch (error) {
        console.error('❌ Error:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// 🚀 START SERVER
// ============================================
app.listen(PORT, () => {
    console.log(`✅ Server running on port ${PORT}`);
});