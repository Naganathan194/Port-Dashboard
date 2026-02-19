require('dotenv').config();
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const cors = require('cors');
const path = require('path');
const nodemailer = require('nodemailer');
const QRCode = require('qrcode');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// ─── CONFIG ───────────────────────────────────────────────────────────────────
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const EMAIL_USER  = process.env.EMAIL_USER  || 'your@gmail.com';
const EMAIL_PASS  = process.env.EMAIL_PASS  || 'your_app_password';
const APP_NAME    = process.env.APP_NAME    || 'EventManager';
const PORT        = process.env.PORT        || 5000;

let dbClient = null;

// ─── MAILER ───────────────────────────────────────────────────────────────────
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: EMAIL_USER, pass: EMAIL_PASS }
});

async function sendMail(to, subject, html, attachments = []) {
  try {
    await transporter.sendMail({ from: `"${APP_NAME}" <${EMAIL_USER}>`, to, subject, html, attachments });
    console.log(`📧 Mail sent to ${to}`);
  } catch (err) {
    console.error('Mail error:', err.message);
  }
}

// ─── MONGO ────────────────────────────────────────────────────────────────────
async function connectToMongo() {
  if (!dbClient) {
    dbClient = new MongoClient(MONGODB_URI);
    await dbClient.connect();
    console.log('✅ Connected to MongoDB');
  }
  return dbClient;
}

// ─── STATIC ───────────────────────────────────────────────────────────────────
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'dashboard.html')));

// ─── DATABASES ────────────────────────────────────────────────────────────────
app.get('/api/databases', async (req, res) => {
  try {
    const client = await connectToMongo();
    const dbs = await client.db().admin().listDatabases();
    const names = dbs.databases.map(d => d.name)
      .filter(n => !['admin','local','config'].includes(n));
    res.json(names);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── COLLECTIONS ──────────────────────────────────────────────────────────────
app.get('/api/databases/:db/collections', async (req, res) => {
  try {
    const client = await connectToMongo();
    const cols = await client.db(req.params.db).listCollections().toArray();
    res.json(cols.map(c => c.name));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Create collection
app.post('/api/databases/:db/collections', async (req, res) => {
  try {
    const client = await connectToMongo();
    await client.db(req.params.db).createCollection(req.body.name);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Delete collection
app.delete('/api/databases/:db/collections/:col', async (req, res) => {
  try {
    const client = await connectToMongo();
    await client.db(req.params.db).collection(req.params.col).drop();
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── DOCUMENTS ────────────────────────────────────────────────────────────────
app.get('/api/databases/:db/collections/:col/documents', async (req, res) => {
  try {
    const client = await connectToMongo();
    const docs = await client.db(req.params.db).collection(req.params.col)
      .find({}).limit(500).toArray();
    res.json(docs);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/databases/:db/collections/:col/documents/:id', async (req, res) => {
  try {
    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(req.params.id) }; }
    catch { query = { _id: req.params.id }; }
    const doc = await client.db(req.params.db).collection(req.params.col).findOne(query);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    res.json(doc);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// CREATE document
app.post('/api/databases/:db/collections/:col/documents', async (req, res) => {
  try {
    const client = await connectToMongo();
    const result = await client.db(req.params.db).collection(req.params.col)
      .insertOne({ ...req.body, createdAt: new Date(), status: 'pending' });
    res.json({ success: true, id: result.insertedId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// UPDATE document
app.put('/api/databases/:db/collections/:col/documents/:id', async (req, res) => {
  try {
    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(req.params.id) }; }
    catch { query = { _id: req.params.id }; }
    const { _id, ...updateData } = req.body;
    await client.db(req.params.db).collection(req.params.col)
      .updateOne(query, { $set: { ...updateData, updatedAt: new Date() } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE document
app.delete('/api/databases/:db/collections/:col/documents/:id', async (req, res) => {
  try {
    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(req.params.id) }; }
    catch { query = { _id: req.params.id }; }
    await client.db(req.params.db).collection(req.params.col).deleteOne(query);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── APPROVE ──────────────────────────────────────────────────────────────────
app.post('/api/databases/:db/collections/:col/documents/:id/approve', async (req, res) => {
  try {
    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(req.params.id) }; }
    catch { query = { _id: req.params.id }; }

    const doc = await client.db(req.params.db).collection(req.params.col).findOne(query);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    // Generate unique QR token
    const qrToken = crypto.randomBytes(16).toString('hex');
    const qrPayload = JSON.stringify({
      id: req.params.id,
      token: qrToken,
      collection: req.params.col,
      db: req.params.db
    });

    // Generate QR code as PNG buffer (for email attachment) and base64 data URL (for DB/dashboard)
    const qrOptions = { errorCorrectionLevel: 'H', margin: 2, width: 300, color: { dark: '#1e293b', light: '#ffffff' } };
    const [qrBuffer, qrDataUrl] = await Promise.all([
      QRCode.toBuffer(qrPayload, qrOptions),
      QRCode.toDataURL(qrPayload, qrOptions)
    ]);

    // Save approval + QR to DB
    await client.db(req.params.db).collection(req.params.col).updateOne(query, {
      $set: {
        status: 'approved',
        approvedAt: new Date(),
        qrToken,
        qrCode: qrDataUrl,
        checkedIn: false,
        checkInTime: null
      }
    });

    // Send approval email with QR
    const email = doc.email || doc.mail || doc.Email;
    const name  = doc.firstName || doc.fullName || doc.name || doc.candidateName || 'Attendee';
    const event = doc.eventName || doc.event || req.params.col;

    if (email) {
      const qrCid = `qrcode_${req.params.id}@eventmanager`;
      const html = `
      <div style="font-family:'Segoe UI',sans-serif;max-width:600px;margin:auto;background:#0f172a;border-radius:16px;overflow:hidden;color:#e2e8f0">
        <div style="background:linear-gradient(135deg,#6366f1,#8b5cf6);padding:40px 32px;text-align:center">
          <h1 style="margin:0;color:#fff;font-size:28px;font-weight:700">🎉 You're In!</h1>
          <p style="color:#c7d2fe;margin:8px 0 0">Seat Confirmed</p>
        </div>
        <div style="padding:32px">
          <p style="font-size:16px">Hi <strong>${name}</strong>,</p>
          <p>Your registration for <strong style="color:#818cf8">${event}</strong> has been <span style="color:#4ade80;font-weight:700">approved</span>! 🎊</p>
          <div style="background:#1e293b;border-radius:12px;padding:24px;text-align:center;margin:24px 0">
            <p style="margin:0 0 16px;color:#94a3b8;font-size:14px;text-transform:uppercase;letter-spacing:1px">Your Entry QR Code</p>
            <img src="cid:${qrCid}" alt="QR Code" style="width:200px;height:200px;border-radius:8px;border:4px solid #6366f1"/>
            <p style="color:#64748b;font-size:12px;margin:12px 0 0">Present this QR at the entrance</p>
          </div>
          <p style="color:#94a3b8;font-size:14px">Your QR code is also attached as a PNG file — save it to your phone for easy check-in.</p>
          <div style="border-top:1px solid #334155;margin-top:24px;padding-top:16px;text-align:center;color:#64748b;font-size:12px">
            <p>${APP_NAME} · Automated notification</p>
          </div>
        </div>
      </div>`;
      const attachments = [{
        filename: `entry_qr_${name.replace(/\s+/g,'_')}.png`,
        content: qrBuffer,
        contentType: 'image/png',
        cid: qrCid
      }];
      await sendMail(email, `✅ Approved! Your seat for ${event} is confirmed`, html, attachments);
    }

    res.json({ success: true, qrCode: qrDataUrl });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// ─── REJECT ───────────────────────────────────────────────────────────────────
app.post('/api/databases/:db/collections/:col/documents/:id/reject', async (req, res) => {
  try {
    const { reason } = req.body;
    if (!reason) return res.status(400).json({ error: 'Reason required' });

    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(req.params.id) }; }
    catch { query = { _id: req.params.id }; }

    const doc = await client.db(req.params.db).collection(req.params.col).findOne(query);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    await client.db(req.params.db).collection(req.params.col).updateOne(query, {
      $set: { status: 'rejected', rejectedAt: new Date(), rejectionReason: reason }
    });

    const email = doc.email || doc.mail || doc.Email;
    const name  = doc.firstName || doc.fullName || doc.name || doc.candidateName || 'Attendee';
    const event = doc.eventName || doc.event || req.params.col;

    if (email) {
      const html = `
      <div style="font-family:'Segoe UI',sans-serif;max-width:600px;margin:auto;background:#0f172a;border-radius:16px;overflow:hidden;color:#e2e8f0">
        <div style="background:linear-gradient(135deg,#ef4444,#dc2626);padding:40px 32px;text-align:center">
          <h1 style="margin:0;color:#fff;font-size:28px;font-weight:700">Registration Update</h1>
        </div>
        <div style="padding:32px">
          <p style="font-size:16px">Hi <strong>${name}</strong>,</p>
          <p>We regret to inform you that your registration for <strong style="color:#f87171">${event}</strong> has not been approved.</p>
          <div style="background:#1e293b;border-radius:12px;padding:24px;margin:24px 0;border-left:4px solid #ef4444">
            <p style="margin:0 0 8px;color:#94a3b8;font-size:12px;text-transform:uppercase;letter-spacing:1px">Reason</p>
            <p style="margin:0;color:#fca5a5;font-size:15px">${reason}</p>
          </div>
          <p style="color:#94a3b8;font-size:14px">If you have any questions, please contact the event organizer.</p>
          <div style="border-top:1px solid #334155;margin-top:24px;padding-top:16px;text-align:center;color:#64748b;font-size:12px">
            <p>${APP_NAME} · Automated notification</p>
          </div>
        </div>
      </div>`;
      await sendMail(email, `Registration Update for ${event}`, html);
    }

    res.json({ success: true });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// ─── QR SCAN / CHECK-IN ───────────────────────────────────────────────────────
app.post('/api/scan', async (req, res) => {
  try {
    const { qrData } = req.body;
    let payload;
    try { payload = JSON.parse(qrData); }
    catch { return res.status(400).json({ error: 'Invalid QR data' }); }

    const { id, token, collection, db } = payload;
    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(id) }; }
    catch { query = { _id: id }; }

    const doc = await client.db(db).collection(collection).findOne(query);
    if (!doc) return res.status(404).json({ error: 'Attendee not found' });
    if (doc.qrToken !== token) return res.status(400).json({ error: 'Invalid QR code' });

    res.json({ success: true, document: doc, db, collection });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/checkin', async (req, res) => {
  try {
    const { id, db, collection } = req.body;
    const client = await connectToMongo();
    let query;
    try { query = { _id: new ObjectId(id) }; }
    catch { query = { _id: id }; }

    const doc = await client.db(db).collection(collection).findOne(query);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (doc.checkedIn) return res.status(400).json({ error: 'Already checked in', doc });

    const checkInTime = new Date();
    await client.db(db).collection(collection).updateOne(query, {
      $set: { checkedIn: true, checkInTime }
    });

    res.json({ success: true, checkInTime });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── STATS ────────────────────────────────────────────────────────────────────
app.get('/api/databases/:db/collections/:col/stats', async (req, res) => {
  try {
    const client = await connectToMongo();
    const col = client.db(req.params.db).collection(req.params.col);
    const [total, approved, rejected, checkedIn, pending] = await Promise.all([
      col.countDocuments(),
      col.countDocuments({ status: 'approved' }),
      col.countDocuments({ status: 'rejected' }),
      col.countDocuments({ checkedIn: true }),
      col.countDocuments({ status: 'pending' })
    ]);
    res.json({ total, approved, rejected, checkedIn, pending });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── START ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => console.log(`🚀 Server on http://localhost:${PORT}`));

process.on('SIGINT', async () => {
  if (dbClient) await dbClient.close();
  process.exit(0);
});