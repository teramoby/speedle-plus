package condexpr

import (
	"reflect"
	"testing"
)

func TestExpressionDiagnostics(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{"x == [a", "Unclosed parameter bracket"},
		{"x == 'a", "Unclosed string literal"},
		{"x == 'a\\", "Unexpected end of escape sequence"},
	} {
		_, err := NewEvaluableExpression(tc.input)
		if syntax, ok := err.(*ExpressionError); !ok || syntax.Position != 5 || syntax.Message != tc.want {
			t.Errorf("%q: got %#v, want %q at position 5", tc.input, err, tc.want)
		}
	}

	expr, err := NewEvaluableExpression("a ? b : c")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := expr.ToSQLQuery(); err == nil || err.Error() != "Ternary operators are unsupported in SQL output" {
		t.Errorf("unexpected SQL diagnostic: %v", err)
	}

	method := reflect.ValueOf(func(int) {})
	for _, tc := range []struct {
		count int
		want  string
	}{
		{0, "Too few arguments to parameter call: got 0 arguments, expected 1"},
		{2, "Too many arguments to parameter call: got 2 arguments, expected 1"},
	} {
		if _, err := typeConvertParams(method, make([]reflect.Value, tc.count)); err == nil || err.Error() != tc.want {
			t.Errorf("got %v, want %q", err, tc.want)
		}
	}
}
