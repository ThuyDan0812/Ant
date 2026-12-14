# Ăn't — Real-Time Multi-Device Mobile Web App

## 1. Run Locally (Test on Multiple Phones on Same Wi-Fi)
```bash
npm install
npm start
```
Open `http://<your-computer-LAN-IP>:3000` on your phone, scan the QR code from your friends' phones, and play live!

## 2. Deploy Live Free HTTPS URL (2 Minutes on Render.com)
1. Push this folder to a GitHub repository.
2. Go to https://render.com -> New -> Blueprint (or Web Service) -> Connect your repo.
3. Render automatically reads `render.yaml`, runs `npm install` + `npm start`, and gives you a live `https://ant-eat-realtime.onrender.com` URL.
4. Open the live URL on Phone 1, let friends scan the QR code on Phones 2, 3, 4 — all 7 screens sync in real time via Socket.IO!
