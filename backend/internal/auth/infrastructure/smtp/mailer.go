package smtp

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	netsmtp "net/smtp"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Host     string
	Port     int
	TLSMode  string // "tls" (implicit TLS, e.g. port 465) | "starttls" (e.g. port 587)
	From     string
	User     string
	Password string
}

func (c Config) Configured() bool {
	return strings.TrimSpace(c.Host) != "" &&
		c.Port > 0 &&
		strings.TrimSpace(c.From) != "" &&
		strings.TrimSpace(c.User) != "" &&
		strings.TrimSpace(c.Password) != ""
}

// Mailer delivers Sera-styled multipart HTML + plaintext OTP emails via SMTP TLS/STARTTLS.
type Mailer struct {
	cfg Config
}

func NewMailer(cfg Config) *Mailer {
	return &Mailer{cfg: cfg}
}

func (m *Mailer) SendOTPCode(ctx context.Context, toEmail string, code string, ttlMinutes int) error {
	if !m.cfg.Configured() {
		return errors.New("SMTP no está configurado")
	}

	boundaryBytes := make([]byte, 12)
	_, _ = rand.Read(boundaryBytes)
	boundary := "sera-otp-" + hex.EncodeToString(boundaryBytes)

	subject := fmt.Sprintf("Tu código de acceso a Sera: %s", code)
	plainBody := buildPlainOTPBody(code, ttlMinutes)
	htmlBody := buildSeraHTMLOTPBody(code, ttlMinutes)

	var msg bytes.Buffer
	fmt.Fprintf(&msg, "From: AGI-Sera <%s>\r\n", m.cfg.From)
	fmt.Fprintf(&msg, "To: %s\r\n", toEmail)
	fmt.Fprintf(&msg, "Subject: %s\r\n", encodeRFC2047UTF8(subject))
	fmt.Fprintf(&msg, "Date: %s\r\n", time.Now().UTC().Format(time.RFC1123Z))
	msg.WriteString("MIME-Version: 1.0\r\n")
	fmt.Fprintf(&msg, "Content-Type: multipart/alternative; boundary=%q\r\n", boundary)
	msg.WriteString("\r\n")

	// Part 1: Plain text
	fmt.Fprintf(&msg, "--%s\r\n", boundary)
	msg.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	msg.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	msg.WriteString(plainBody)
	msg.WriteString("\r\n\r\n")

	// Part 2: Rich Sera HTML
	fmt.Fprintf(&msg, "--%s\r\n", boundary)
	msg.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
	msg.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	msg.WriteString(htmlBody)
	msg.WriteString("\r\n\r\n")
	fmt.Fprintf(&msg, "--%s--\r\n", boundary)

	return m.sendRaw(ctx, toEmail, msg.Bytes())
}

func (m *Mailer) sendRaw(ctx context.Context, toEmail string, payload []byte) error {
	addr := net.JoinHostPort(m.cfg.Host, strconv.Itoa(m.cfg.Port))
	tlsCfg := &tls.Config{
		ServerName: m.cfg.Host,
		MinVersion: tls.VersionTLS12,
	}

	dialer := &net.Dialer{Timeout: 12 * time.Second}
	var conn net.Conn
	var err error

	tlsMode := strings.ToLower(strings.TrimSpace(m.cfg.TLSMode))
	if tlsMode == "" {
		if m.cfg.Port == 465 {
			tlsMode = "tls"
		} else {
			tlsMode = "starttls"
		}
	}

	if tlsMode == "tls" || tlsMode == "ssl" {
		tlsDialer := &tls.Dialer{NetDialer: dialer, Config: tlsCfg}
		conn, err = tlsDialer.DialContext(ctx, "tcp", addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("smtp dial failed: %w", err)
	}
	defer conn.Close()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	}

	client, err := netsmtp.NewClient(conn, m.cfg.Host)
	if err != nil {
		return fmt.Errorf("smtp client init failed: %w", err)
	}
	defer client.Close()

	if tlsMode == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(tlsCfg); err != nil {
				return fmt.Errorf("smtp starttls failed: %w", err)
			}
		}
	}

	auth := netsmtp.PlainAuth("", m.cfg.User, m.cfg.Password, m.cfg.Host)
	if err := client.Auth(auth); err != nil {
		return fmt.Errorf("smtp auth failed: %w", err)
	}
	if err := client.Mail(m.cfg.From); err != nil {
		return fmt.Errorf("smtp MAIL FROM failed: %w", err)
	}
	if err := client.Rcpt(toEmail); err != nil {
		return fmt.Errorf("smtp RCPT TO failed: %w", err)
	}

	w, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp DATA failed: %w", err)
	}
	if _, err := w.Write(payload); err != nil {
		_ = w.Close()
		return fmt.Errorf("smtp write failed: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("smtp close data failed: %w", err)
	}
	return client.Quit()
}

func encodeRFC2047UTF8(s string) string {
	var b strings.Builder
	b.WriteString("=?UTF-8?Q?")
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == ' ' {
			b.WriteByte('_')
		} else if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == ':' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "=%02X", c)
		}
	}
	b.WriteString("?=")
	return b.String()
}

func buildPlainOTPBody(code string, ttlMinutes int) string {
	return fmt.Sprintf(
		"AGI-Sera — Código de acceso\n\n"+
			"Tu código de verificación de 6 dígitos es:\n\n"+
			"    %s\n\n"+
			"Este código expira en %d minutos y es de un solo uso.\n"+
			"Si no solicitaste este acceso, puedes ignorar este correo.\n\n"+
			"— Sera · aethelvance.com",
		code,
		ttlMinutes,
	)
}

func buildSeraHTMLOTPBody(code string, ttlMinutes int) string {
	return fmt.Sprintf(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <title>Código de acceso — AGI-Sera</title>
</head>
<body style="margin:0;padding:0;background-color:#05060a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f5f7fa;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="background-color:#05060a;background-image:radial-gradient(circle at 50%% 0%%, rgba(255,31,75,0.16) 0%%, rgba(5,6,10,0) 58%%);padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" border="0" style="max-width:460px;background-color:#111319;border:1px solid rgba(255,255,255,0.09);border-radius:20px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,0.65);">
          <!-- Subtle Sera crimson-ruby top accent -->
          <tr>
            <td style="height:3px;background:linear-gradient(90deg, rgba(255,31,75,0) 0%%, #ff1f4b 50%%, rgba(255,31,75,0) 100%%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <!-- Logo + Wordmark -->
          <tr>
            <td align="center" style="padding:36px 32px 18px 32px;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" valign="middle" style="width:42px;height:42px;border-radius:12px;background-color:#07080d;border:1px solid rgba(255,255,255,0.14);text-align:center;">
                    <svg xmlns="http://www.w3.org/2000/svg" width="22" height="28" viewBox="0 0 115.4239 170.7914" style="display:inline-block;vertical-align:middle;">
                      <g transform="translate(-286.89624,-68.452286)">
                        <path fill="#ffffff" d="m 320.54164,237.60597 c -8.52774,-9.56102 -14.01138,-19.90989 -16.30308,-30.76762 -0.98854,-4.68354 -1.15892,-11.24708 -0.40626,-15.65016 0.71932,-4.20803 2.02307,-8.15619 4.09327,-12.39567 1.85646,-3.80177 2.98712,-5.67767 7.65466,-12.7 5.12991,-7.71796 7.08279,-12.34946 7.07417,-16.77722 -0.01,-4.9657 -1.42187,-7.94354 -8.73181,-18.41236 -4.19408,-6.0065 -6.52065,-10.56987 -7.88264,-15.46116 -0.6395,-2.2966 -0.70476,-2.95851 -0.70603,-7.16071 -0.002,-5.16491 0.3463,-6.95109 2.08769,-10.720106 2.57913,-5.582193 7.72618,-10.629097 14.14403,-13.868814 5.0691,-2.558876 9.6916,-4.069101 21.94275,-7.168965 10.09285,-2.553756 15.43396,-4.298763 19.858,-6.487852 1.83977,-0.910347 3.37983,-1.621977 3.42235,-1.581399 0.15379,0.14675 -3.53669,2.905875 -5.61893,4.200908 -2.9888,1.858851 -9.35063,4.867048 -14.03755,6.637655 -13.62971,5.148989 -19.17937,7.755451 -23.53653,11.054198 -3.33946,2.52826 -5.46454,4.915874 -6.99697,7.861411 -1.52757,2.936174 -1.95725,5.016074 -1.80766,8.750044 0.23593,5.88925 2.19296,10.09583 8.96883,19.2782 5.48581,7.43414 7.6706,11.28146 9.11079,16.04367 0.63877,2.11222 0.72273,2.82963 0.74312,6.35 0.0256,4.42327 -0.2779,6.01369 -1.86789,9.78802 -1.39149,3.30313 -3.02241,5.82887 -8.2801,12.82306 -5.89369,7.84023 -8.07315,11.12275 -9.93268,14.95975 -2.81113,5.80055 -3.69162,9.82456 -3.6762,16.80104 0.0111,5.04867 0.34727,7.90677 1.4467,12.30151 1.76135,7.04065 5.40356,15.3012 9.4915,21.52679 0.87384,1.33079 1.5017,2.41685 1.39524,2.41346 -0.10646,-0.003 -0.84841,-0.74034 -1.64877,-1.63768 z m 15.875,-5.34449 c 0,-0.06 0.8632,-0.4319 1.91823,-0.82636 12.73918,-4.763 24.44319,-11.99265 30.65597,-18.93642 7.73087,-8.64047 10.20355,-17.23501 7.38384,-25.66475 -1.42492,-4.25989 -3.16638,-6.9251 -9.61761,-14.71924 -6.63699,-8.01855 -8.61467,-11.09568 -10.26084,-15.96513 -1.09145,-3.22858 -1.35536,-7.8569 -0.64863,-11.37544 1.11125,-5.53249 3.42164,-9.79235 11.54125,-21.27953 6.92393,-9.7956 9.28096,-15.2679 9.68672,-22.48958 0.21772,-3.875131 -0.33766,-6.734517 -2.41534,-12.43542 -0.41676,-1.143546 0.92474,0.823334 2.07526,3.042708 3.54813,6.844385 3.99134,14.492302 1.30992,22.603572 -1.25458,3.79508 -2.87651,7.11832 -6.97524,14.29186 -5.70527,9.98529 -6.99984,13.19867 -7.31477,18.15673 -0.38675,6.08876 1.81765,10.51404 9.67761,19.42759 6.71853,7.61911 9.68781,12.20414 11.22871,17.33887 0.97137,3.23686 1.232,5.00239 1.232,8.34553 0,7.52046 -2.6611,14.04667 -8.40716,20.61813 -7.48337,8.55833 -21.46575,15.77284 -37.39761,19.29611 -3.08428,0.68208 -3.67231,0.77347 -3.67231,0.57077 z m -46.96354,-0.91496 c -2.83641,-1.76162 -3.40582,-5.2248 -1.23994,-7.54128 2.03324,-2.17461 5.37158,-1.96717 7.30654,0.45402 1.27301,1.59289 1.47298,5.3861 -1.46787,7.03895 -1.26239,0.7095 -3.49635,0.73297 -4.59873,0.0483 z M 395.46324,84.694595 c -2.69757,-1.335264 -3.4697,-4.84116 -1.59195,-7.228335 2.03095,-2.581926 6.46905,-2.131457 7.90135,0.80199 2.07232,4.244217 -2.11062,8.504687 -6.3094,6.426345 z"/>
                      </g>
                    </svg>
                  </td>
                  <td style="padding-left:12px;">
                    <span style="font-size:18px;font-weight:700;letter-spacing:0.22em;color:#ffffff;">SERA</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Heading -->
          <tr>
            <td align="center" style="padding:4px 32px 10px 32px;">
              <h1 style="margin:0;font-size:21px;font-weight:600;color:#ffffff;letter-spacing:-0.01em;">Tu código de verificación</h1>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 32px 24px 32px;">
              <p style="margin:0;font-size:14px;line-height:1.55;color:#9ea5b4;">
                Ingresa este código de 6 dígitos para despertar tu sesión privada con Sera.
              </p>
            </td>
          </tr>
          <!-- 6-digit OTP box (pure digits with CSS letter-spacing for clean 1-click copy) -->
          <tr>
            <td align="center" style="padding:0 32px 26px 32px;">
              <div style="background-color:#08090e;border:1px solid rgba(255,255,255,0.12);border-radius:14px;padding:22px 16px;">
                <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:36px;font-weight:700;letter-spacing:0.32em;color:#ffffff;display:inline-block;padding-left:0.32em;user-select:all;-webkit-user-select:all;-moz-user-select:all;">%s</span>
              </div>
              <p style="margin:10px 0 0 0;font-size:11.5px;color:#7a8293;">
                Haz doble clic o mantén presionado el código para copiarlo sin espacios.
              </p>
            </td>
          </tr>
          <!-- Security metadata -->
          <tr>
            <td align="center" style="padding:0 32px 30px 32px;">
              <p style="margin:0;font-size:12.5px;line-height:1.55;color:#7e8698;">
                Válido durante <strong style="color:#d9dee8;">%d minutos</strong> y de un solo uso.<br/>
                Si no pediste entrar, puedes ignorar este mensaje.
              </p>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td align="center" style="padding:16px 24px;border-top:1px solid rgba(255,255,255,0.06);background-color:#0d0f14;">
              <span style="font-size:11px;letter-spacing:0.12em;color:#666e80;text-transform:uppercase;">AGI-Sera &middot; Acceso seguro &middot; aethelvance.com</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`, code, ttlMinutes)
}
