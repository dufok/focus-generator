FROM nginx:alpine

# pure static site — Web Audio runs entirely in the browser, no backend
COPY index.html styles.css app.js /usr/share/nginx/html/

EXPOSE 80
