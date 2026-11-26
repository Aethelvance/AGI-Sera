package domain

import "testing"

func TestSentenceBufferSplitsStreamingTokensCleanly(t *testing.T) {
	buf := NewSentenceBuffer()

	var out []string
	tokens := []string{
		"Hola", ", ", "ya estoy ", "lista. ",
		"El valor ", "es 3.14 ", "hoy! ",
		"¿Seguimos?",
	}

	for _, tok := range tokens {
		out = append(out, buf.Push(tok)...)
	}
	if tail := buf.Flush(); tail != "" {
		out = append(out, tail)
	}

	want := []string{
		"Hola, ya estoy lista.",
		"El valor es 3.14 hoy!",
		"¿Seguimos?",
	}

	if len(out) != len(want) {
		t.Fatalf("got %d sentences (%v), want %d (%v)", len(out), out, len(want), want)
	}
	for i := range want {
		if out[i] != want[i] {
			t.Errorf("sentence[%d] = %q, want %q", i, out[i], want[i])
		}
	}
}

func TestSentenceBufferSanitizesMarkdown(t *testing.T) {
	buf := NewSentenceBuffer()
	out := buf.Push("**Claro**, usa `Kokoro` ahora. ")
	if len(out) != 1 || out[0] != "Claro, usa Kokoro ahora." {
		t.Fatalf("unexpected sanitized output: %v", out)
	}
}

func TestSentenceBufferKeepsClosingQuotesAttached(t *testing.T) {
	buf := NewSentenceBuffer()
	var out []string
	out = append(out, buf.Push("Empieza «Si los hombres supiesen…». ")...)
	out = append(out, buf.Push("Siguiente frase.")...)
	if tail := buf.Flush(); tail != "" {
		out = append(out, tail)
	}

	if len(out) != 2 {
		t.Fatalf("expected 2 clean sentences without punctuation-only chunks, got %v", out)
	}
	if out[0] != "Empieza «Si los hombres supiesen…»." {
		t.Errorf("sentence[0] = %q", out[0])
	}
}

func TestSentenceBufferCutsLongFirstClauseAtCommaWithoutSplittingWords(t *testing.T) {
	buf := NewSentenceBuffer()

	// Short greeting comma must NOT split prematurely
	if got := buf.Push("Hola, soy Sera "); len(got) != 0 {
		t.Fatalf("unexpected early cut on short comma: %v", got)
	}

	// Once first clause exceeds 45 runes and hits comma + space, it emits cleanly
	got := buf.Push("y me encanta conversar contigo sobre ideas nuevas, así que empecemos ahora. ")
	if len(got) != 2 {
		t.Fatalf("expected 2 clean clauses, got %v", got)
	}
	if got[0] != "Hola, soy Sera y me encanta conversar contigo sobre ideas nuevas," {
		t.Errorf("first clause = %q", got[0])
	}
	if got[1] != "así que empecemos ahora." {
		t.Errorf("second clause = %q", got[1])
	}
}
