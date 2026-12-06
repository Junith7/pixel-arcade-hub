PIXEL ARCADE HUB — FREE WEBSITE (RENDER.COM) & TERMUX GUIDE
==============================================================

OPTION 1: FREE PERMANENT WEBSITE (RENDER.COM - NO TERMUX NEEDED!)
----------------------------------------------------------------
1. Create a free account on GitHub.com and Render.com.
2. Create a new GitHub repository and upload all files inside this zip
   (package.json, server.js, and the public/ folder).
3. On Render.com -> New + -> Web Service -> Connect your GitHub repo:
   - Runtime: Node
   - Build Command: (leave empty or "npm install")
   - Start Command: node server.js
   - Instance Type: Free
4. Click "Create Web Service". Render gives you a permanent link like:
   https://pixel-arcade-hub.onrender.com
5. Open that link anytime! Pick Ludo or 3D Snake, click ONLINE -> CREATE,
   use "+ ADD BOT" if you want bots, or share the 4-letter Room Code!

OPTION 2: TERMUX (QUICK LOCAL/TUNNEL HOSTING)
---------------------------------------------
1. unzip ~/storage/downloads/pixel_arcade_hub.zip -d ~/arcade
2. cd ~/arcade && node server.js
3. In session 2: cloudflared tunnel --url http://localhost:3000
