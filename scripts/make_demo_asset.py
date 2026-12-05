import os
import sys

from PIL import Image, ImageDraw, ImageFont

W, H = 900, 620
OUT = os.path.join("docs", "assets")


def font(size, bold=False):
    names = ["segoeuib.ttf", "arialbd.ttf"] if bold else ["segoeui.ttf", "arial.ttf"]
    for name in names:
        path = os.path.join("C:/Windows/Fonts", name)
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    path = "/usr/share/fonts/truetype/dejavu/DejaVuSans%s.ttf" % ("-Bold" if bold else "")
    if os.path.exists(path):
        return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def frame(dot_on=True):
    img = Image.new("RGB", (W, H), "#eef1f5")
    d = ImageDraw.Draw(img)

    # Окно браузера и адресная строка.
    d.rectangle([0, 0, W, 64], fill="#dee3ea")
    for i, color in enumerate(("#e0554d", "#e5b93c", "#5bb849")):
        d.ellipse([18 + i * 22, 24, 32 + i * 22, 38], fill=color)
    d.rounded_rectangle([90, 14, W - 14, 50], 10, fill="#ffffff", outline="#c3cad4")
    d.text((110, 32), "https://demo.angarika.ru", font=font(17), fill="#444a54", anchor="lm")

    # Карточка формы.
    cx0, cy0, cx1, cy1 = 170, 100, 730, 540
    d.rounded_rectangle([cx0, cy0, cx1, cy1], 16, fill="white", outline="#d7dde6")
    d.text(
        ((cx0 + cx1) // 2, cy0 + 34),
        "Контактная форма",
        font=font(22, True),
        fill="#1f2733",
        anchor="mm",
    )

    y = cy0 + 66

    def field(label, value, box_h):
        nonlocal y
        d.text((cx0 + 34, y), label, font=font(15), fill="#7a8494")
        y += 26
        d.rounded_rectangle(
            [cx0 + 34, y, cx1 - 34, y + box_h], 8, fill="#f7f9fb", outline="#ccd4de"
        )
        text_y = y + 10
        for line in value.split("\n"):
            d.text((cx0 + 46, text_y), line, font=font(16), fill="#222831")
            text_y += 22
        y += box_h + 22

    field("Имя", "Алиса", 36)
    field("Email", "alisa@angarika.ru", 36)
    field("Сообщение", "Здравствуйте, хочу\nпопробовать Angarika в проекте", 58)

    # Кнопка.
    button_w = 190
    bx1 = cx1 - 34
    d.rounded_rectangle([bx1 - button_w, 448, bx1, 490], 8, fill="#2b6cb0")
    d.text(
        (bx1 - button_w / 2, 469),
        "Отправить",
        font=font(16, True),
        fill="white",
        anchor="mm",
    )

    # Статус с мигающей точкой.
    if dot_on:
        d.ellipse([cx0 + 34, 460, cx0 + 46, 472], fill="#2f9e44")
    d.text(
        (cx0 + 56, 466),
        "Письмо отправлено",
        font=font(16, True),
        fill="#2f9e44",
        anchor="lm",
    )

    d.text(
        (W / 2, 566),
        "SmtpMail → Postfix (DKIM)   ·   demo.angarika.ru",
        font=font(14),
        fill="#8a93a1",
        anchor="mm",
    )
    return img


os.makedirs(OUT, exist_ok=True)

# Статичный PNG — основной вариант для README.
frame(dot_on=True).save(os.path.join(OUT, "demo.png"))

# GIF с мигающей точкой — опционально, loop 0.
if "--gif" in sys.argv:
    frames = [frame(on) for on in (True, True, False, False, True, True, False, False)]
    frames[0].save(
        os.path.join(OUT, "demo.gif"),
        save_all=True,
        append_images=frames[1:],
        duration=450,
        loop=0,
    )

print("ok:", sorted(os.listdir(OUT)))
