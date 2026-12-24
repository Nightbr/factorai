//! Which `~/` and `$HOME/` in a shell command the shell would expand
//! (specs/05-features.md § F21).
//!
//! **This follows quoting and nothing else.** It runs nothing, looks up no
//! variable and does not know what a command does. It only has to be right about
//! commands as agents write them: a misread one costs a path missed, or one more
//! candidate for F21 to compare against the registered checkouts.

use std::ops::Range;

const HOME_VARIABLES: [&[u8]; 2] = [b"$HOME", b"${HOME}"];

/// What the scan is inside of. Each substitution starts its own quoting, so
/// these nest.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Within {
	/// The command line itself, `( )` or `$( )`.
	Command,
	Backticks,
	DoubleQuotes,
}

/// A here-document whose body starts on the next line.
struct Heredoc {
	end_word: Vec<u8>,
	/// `<<-`, which lets tabs stand before the end word.
	indented: bool,
}

/// Every home expression that is live, in order: the bytes that stand for the
/// home directory, up to and not including the `/` that follows.
///
/// - `~` is live only outside every quote, at the start of a word or of an
///   assignment's value (`WT=~/wt`).
/// - `$HOME` and `${HOME}` are live in double quotes too, and the closing quote
///   may come before the `/`, as in `"$HOME"/wt`.
/// - A comment and a here-document's body are text. The body is skipped even when
///   the shell would expand it, because it is a script or a message being written
///   and not a place the agent works in.
///
/// As for an absolute path, a redirect's `>` is not the start of a word.
pub fn live_home_prefixes(command: &str) -> Vec<Range<usize>> {
	let mut live = Vec::new();
	if !["~/", "$HOME", "${HOME}"].iter().any(|home| command.contains(home)) {
		return live;
	}
	let bytes = command.as_bytes();
	let mut nesting = vec![Within::Command];
	let mut heredocs = Vec::new();
	let mut i = 0;
	while i < bytes.len() {
		let within = nesting.last().copied().unwrap_or(Within::Command);
		let quoted = within == Within::DoubleQuotes;
		let rest = &bytes[i..];
		match bytes[i] {
			b'\\' => i += 2,
			b'$' if rest.starts_with(b"$(") => {
				nesting.push(Within::Command);
				i += 2;
			}
			b'$' => {
				let Some(name) = HOME_VARIABLES.iter().find(|name| rest.starts_with(name)) else {
					i += 1;
					continue;
				};
				let closing = usize::from(rest.get(name.len()) == Some(&b'"'));
				let end = name.len() + closing;
				if rest.get(end) == Some(&b'/') && starts_variable(bytes, i) {
					live.push(i..i + end);
				}
				// Not past the quote: it still has to open or close.
				i += name.len();
			}
			b'`' => {
				if within == Within::Backticks {
					nesting.pop();
				} else {
					nesting.push(Within::Backticks);
				}
				i += 1;
			}
			b'"' => {
				if quoted {
					nesting.pop();
				} else {
					nesting.push(Within::DoubleQuotes);
				}
				i += 1;
			}
			_ if quoted => i += 1,
			b'\'' => i = after_single_quotes(bytes, i),
			b'(' => {
				nesting.push(Within::Command);
				i += 1;
			}
			b')' => {
				if within == Within::Command && nesting.len() > 1 {
					nesting.pop();
				}
				i += 1;
			}
			b'#' if starts_word(bytes, i) => {
				i += rest.iter().position(|b| *b == b'\n').unwrap_or(rest.len());
			}
			b'<' if rest.starts_with(b"<<") => {
				let (heredoc, next) = read_heredoc(bytes, i + 2);
				heredocs.extend(heredoc);
				i = next;
			}
			b'\n' => {
				i += 1;
				for heredoc in heredocs.drain(..) {
					i = after_heredoc(bytes, i, &heredoc);
				}
			}
			b'~' => {
				if rest.starts_with(b"~/") && (starts_word(bytes, i) || starts_value(bytes, i)) {
					live.push(i..i + 1);
				}
				i += 1;
			}
			_ => i += 1,
		}
	}
	live
}

/// Is `i` the first byte of a word?
fn starts_word(bytes: &[u8], i: usize) -> bool {
	i == 0
		|| matches!(
			bytes[i - 1],
			b' ' | b'\t' | b'\n' | b'\r' | b';' | b'&' | b'|' | b'(' | b')' | b'`'
		)
}

/// Is `i` the first byte after `NAME=`? A `~` is expanded there and not after a
/// flag's `=`: `--git-dir=~/wt` reaches git as it is written.
fn starts_value(bytes: &[u8], i: usize) -> bool {
	let Some(name_end) = i.checked_sub(1).filter(|at| bytes[*at] == b'=') else {
		return false;
	};
	let is_name = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_';
	let length = bytes[..name_end].iter().rev().take_while(|b| is_name(b)).count();
	let start = name_end - length;
	length > 0 && !bytes[start].is_ascii_digit() && starts_word(bytes, start)
}

/// Can a variable at `i` be the start of a path, rather than the middle of one?
fn starts_variable(bytes: &[u8], i: usize) -> bool {
	starts_word(bytes, i) || matches!(bytes[i - 1], b'"' | b'=' | b',' | b':' | b'{' | b'[')
}

/// The byte after the single-quoted string that opens at `i`. Nothing is special
/// inside one, except a backslash in the `$'…'` form.
fn after_single_quotes(bytes: &[u8], i: usize) -> usize {
	let escapes = i > 0 && bytes[i - 1] == b'$';
	let mut at = i + 1;
	while at < bytes.len() && bytes[at] != b'\'' {
		at += if escapes && bytes[at] == b'\\' { 2 } else { 1 };
	}
	at + 1
}

/// Read what follows `<<`, and where the scan goes on. `None` when no end word
/// is there to read, as in a here-string's `<<<`.
fn read_heredoc(bytes: &[u8], mut i: usize) -> (Option<Heredoc>, usize) {
	let indented = bytes.get(i) == Some(&b'-');
	i += usize::from(indented);
	while matches!(bytes.get(i), Some(b' ' | b'\t')) {
		i += 1;
	}
	let mut end_word = Vec::new();
	let mut quote = None;
	while let Some(&byte) = bytes.get(i) {
		match (quote, byte) {
			(Some(open), _) if byte == open => quote = None,
			(None, b'\'' | b'"') => quote = Some(byte),
			(None, b'\\') => {}
			(None, _) if byte.is_ascii_whitespace() || b";&|<>()`".contains(&byte) => break,
			_ => end_word.push(byte),
		}
		i += 1;
	}
	((!end_word.is_empty()).then_some(Heredoc { end_word, indented }), i)
}

/// The start of the line after the end word. **A document that never ends was not
/// one**, so the scan stays at `i`: that is how `$((1 << 2))` hides nothing.
fn after_heredoc(bytes: &[u8], i: usize, heredoc: &Heredoc) -> usize {
	let mut at = i;
	while at < bytes.len() {
		let length = bytes[at..].iter().position(|b| *b == b'\n').unwrap_or(bytes.len() - at);
		let mut line = &bytes[at..at + length];
		line = line.strip_suffix(b"\r").unwrap_or(line);
		while let Some(after_tab) = line.strip_prefix(b"\t").filter(|_| heredoc.indented) {
			line = after_tab;
		}
		at += length + 1;
		if line == heredoc.end_word {
			return at;
		}
	}
	i
}

#[cfg(test)]
mod tests {
	use super::live_home_prefixes;

	/// The text of each live expression, with what follows it up to a space.
	fn live(command: &str) -> Vec<&str> {
		live_home_prefixes(command)
			.into_iter()
			.map(|r| command[r.start..].split([' ', '\n', ';', ')']).next().unwrap_or_default())
			.collect()
	}

	#[test]
	fn every_spelling_of_home_is_live() {
		assert_eq!(live("cd ~/wt"), ["~/wt"]);
		assert_eq!(live("cd $HOME/wt"), ["$HOME/wt"]);
		assert_eq!(live("cd ${HOME}/wt"), ["${HOME}/wt"]);
		assert_eq!(live(r#"cd "$HOME/wt""#), [r#"$HOME/wt""#]);
		assert_eq!(live(r#"cd "${HOME}/wt""#), [r#"${HOME}/wt""#]);
		assert_eq!(live(r#"cd "$HOME"/wt"#), [r#"$HOME"/wt"#]);
		assert_eq!(live(r#"cd $HOME"/wt""#), [r#"$HOME"/wt""#]);
	}

	/// What each quoting does to each spelling. Double quotes stop `~` and not
	/// `$HOME`; everything else here stops both.
	#[test]
	fn a_quoted_or_escaped_home_is_literal() {
		for literal in [
			r#"echo "~/wt""#,
			r#"git commit -m "docs: move ~/wt away""#,
			"echo '~/wt'",
			"echo '$HOME/wt'",
			"echo '${HOME}/wt'",
			"echo '$HOME'/wt",
			r"echo $'it\'s ~/wt'",
			r"echo \~/wt",
			r"echo \$HOME/wt",
			r#"echo "\$HOME/wt""#,
			r"echo \${HOME}/wt",
			r#"echo ~"/wt""#,
			"bash -c 'cd ~/wt && ls'",
		] {
			assert!(live(literal).is_empty(), "{literal}");
		}
	}

	/// `#` and `<<` are text in double quotes, so neither may hide what follows.
	#[test]
	fn double_quotes_open_no_comment_and_no_heredoc() {
		assert_eq!(live(r#"echo "a # b" && cd ~/wt"#), ["~/wt"]);
		assert_eq!(live("echo \"a << EOF\"\ncd ~/wt\nEOF"), ["~/wt"]);
	}

	#[test]
	fn a_quote_that_closes_gives_the_rest_back() {
		assert_eq!(live("echo 'a b' && cd ~/wt"), ["~/wt"]);
		assert_eq!(live(r#"echo "it's" && cd ~/wt"#), ["~/wt"]);
		assert_eq!(live(r"echo it\'s && cd ~/wt"), ["~/wt"]);
		assert_eq!(live(r#"echo "a \" b" && cd ~/wt"#), ["~/wt"]);
	}

	/// A substitution starts its own quoting, inside double quotes too.
	#[test]
	fn a_substitution_is_a_command_of_its_own() {
		assert_eq!(live(r#"cat "$(realpath ~/wt)" '~/no'"#), ["~/wt"]);
		assert_eq!(live(r#"echo "`ls ~/wt`" "~/no""#), ["~/wt`\""]);
		assert_eq!(live("(cd ~/wt; ls)"), ["~/wt"]);
		// The inner `)` and the second backtick close one level and no more.
		assert_eq!(live(r#"echo "$( (ls) ; ls ~/wt)" "a ~/no""#), ["~/wt"]);
		assert_eq!(live(r#"echo "`ls` a ~/no""#), [""; 0]);
	}

	#[test]
	fn only_the_whole_name_at_the_start_of_a_word_is_home() {
		for other in [
			"ls ~",
			"ls $HOME",
			"ls ~user/wt",
			"ls a~/wt",
			"ls ../~/wt",
			"ls $HOMEBREW/wt",
			"ls $HOME_DIR/wt",
			"ls ${HOME:-/x}/wt",
			"ls ${HOMEBREW}/wt",
			"ls $OTHER/wt",
			"ls $$HOME/wt",
			"ls foo$HOME/wt",
			"git --git-dir=~/wt status",
			"echo x >~/wt",
		] {
			assert!(live(other).is_empty(), "{other}");
		}
	}

	#[test]
	fn an_assignment_expands_its_value() {
		assert_eq!(live(r#"WT=~/wt; cd "$WT""#), ["~/wt"]);
		assert_eq!(live(r#"export WT="$HOME/wt""#), [r#"$HOME/wt""#]);
		assert_eq!(live("git --git-dir=$HOME/wt status"), ["$HOME/wt"]);
		assert_eq!(live("PATH=/a:$HOME/wt"), ["$HOME/wt"]);
		assert_eq!(live("ls {$HOME/a,$HOME/b}"), ["$HOME/a,$HOME/b}", "$HOME/b}"]);
		assert_eq!(live("a=[$HOME/wt]"), ["$HOME/wt]"]);
	}

	#[test]
	fn a_comment_is_skipped_apostrophe_and_all() {
		assert_eq!(live("# don't use ~/no\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("ls # it's ~/no\ncd ~/wt"), ["~/wt"]);
		// Not at the start of a word, so not a comment.
		assert_eq!(live("echo a#b ~/wt"), ["~/wt"]);
		assert_eq!(live("echo ${#x} ~/wt"), ["~/wt"]);
	}

	/// The shape most commands naming home have: a pull request body, whose
	/// apostrophes would otherwise flip the quoting of all that follows.
	#[test]
	fn a_heredoc_body_is_literal_and_ends_at_its_word() {
		let pr = "gh pr create --body \"$(cat <<'EOF'\nDon't look in ~/no or $HOME/no\nEOF\n)\" && cd ~/wt";
		assert_eq!(live(pr), ["~/wt"]);
		assert_eq!(live("cat <<EOF > ~/wt/a\n$HOME/no\nEOF\nls ~/wt"), ["~/wt/a", "~/wt"]);
		assert_eq!(live("cat <<-\"EOF\"\n\tit's ~/no\n\tEOF\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<A - <<B\n~/no\nA\n~/no\nB\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<\\EOF\nit's ~/no\nEOF\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<EOF\r\nit's ~/no\r\nEOF\r\ncd ~/wt"), ["~/wt"]);
	}

	/// `<<` that opens no document: a here-string, a shift, a missing end word.
	#[test]
	fn a_heredoc_without_its_end_hides_nothing() {
		assert_eq!(live("cat <<<x\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("echo $((1 << 2))\ncd ~/wt"), ["~/wt"]);
		assert_eq!(live("cat <<EOF\ncd ~/wt"), ["~/wt"]);
	}

	#[test]
	fn a_command_that_stops_half_way_does_not_panic() {
		for cut in [
			"'~/a", "\"~/a", "cat <<", "cat <<'", "~/", "$HOME", "${HOME", "\\", "é~/ü '", "$'",
			"$(",
		] {
			live(cut);
		}
	}
}
