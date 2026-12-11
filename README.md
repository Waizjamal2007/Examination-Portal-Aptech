# Exam Portal — Python (AI server) + HTML/CSS/JS

## Local chalana
```
py -m pip install -r requirements.txt
py app.py
```
- Admin:   http://127.0.0.1:5000/Admin/login   (admin@gmail.com / admin)
- Student: http://127.0.0.1:5000/User/login

## Vercel
1. Project upload karo (vercel.json already hai).
2. Vercel > Settings > Environment Variables mein .env wali saari values daal do
   (.gitignore .env ko GitHub pe nahi jaane deta).
3. Live hone ke baad Redis token, Groq key, admin password aur SECRET_KEY badal dena.

THIS SYSTEM IS DESIGNED BY WAIZ JAMAL ASHRAF
