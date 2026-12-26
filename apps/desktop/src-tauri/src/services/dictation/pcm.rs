//! Arithmetic on microphone samples: mono `f32` in `[-1, 1]` throughout.

use std::f32::consts::PI;

/// What the speech model listens to.
pub const RATE: u32 = 16_000;

/// The model has no long-form mode, and its accuracy drops on longer audio.
const LONGEST: usize = 30 * RATE as usize;
/// How far back from [`LONGEST`] to look for a pause to cut at.
const SEARCH: usize = 8 * RATE as usize;
/// The length of silence compared: 100 ms, longer than a stop inside a word.
const WINDOW: usize = RATE as usize / 10;

/// One device's samples at [`RATE`]: a windowed sinc, which is also the
/// low-pass filter that keeps what 16 kHz cannot hold from folding into speech.
/// The two rates meet again every `up` samples, so there are only that many
/// kernels to work out.
pub fn resample(input: &[f32], from: u32) -> Vec<f32> {
	if from == RATE {
		return input.to_vec();
	}
	let shared = gcd(from, RATE);
	let (up, down) = ((RATE / shared) as usize, (from / shared) as usize);
	let cutoff = (up as f32 / down as f32).min(1.0);
	let half = (16.0 / cutoff).ceil() as usize;
	let kernels: Vec<Vec<f32>> = (0..up)
		.map(|phase| {
			let mut kernel: Vec<f32> = (0..=2 * half)
				.map(|i| {
					let x = i as f32 - half as f32 - phase as f32 / up as f32;
					let angle = PI * x * cutoff;
					let sinc = if x == 0.0 { 1.0 } else { angle.sin() / angle };
					sinc * (0.5 + 0.5 * (PI * x / (half + 1) as f32).cos())
				})
				.collect();
			let sum: f32 = kernel.iter().sum();
			kernel.iter_mut().for_each(|k| *k /= sum);
			kernel
		})
		.collect();
	(0..input.len() * up / down)
		.map(|i| {
			let (at, phase) = (i * down / up, i * down % up);
			let first = at.saturating_sub(half);
			let heard = &input[first..input.len().min(at + half + 1)];
			let kernel = &kernels[phase][first + half - at..];
			heard.iter().zip(kernel).map(|(sample, k)| sample * k).sum()
		})
		.collect()
}

fn gcd(a: u32, b: u32) -> u32 {
	if b == 0 {
		a
	} else {
		gcd(b, a % b)
	}
}

/// `samples` in pieces short enough for the model, each cut at the quietest
/// moment near its end rather than through a word.
pub fn pieces(mut samples: &[f32]) -> Vec<&[f32]> {
	let mut out = Vec::new();
	while samples.len() > LONGEST {
		let from = LONGEST - SEARCH;
		let quietest = samples[from..LONGEST]
			.as_chunks::<WINDOW>()
			.0
			.iter()
			.enumerate()
			.min_by(|(_, a), (_, b)| rms(*a).total_cmp(&rms(*b)))
			.map_or(LONGEST, |(i, _)| from + i * WINDOW + WINDOW / 2);
		let (piece, rest) = samples.split_at(quietest);
		out.push(piece);
		samples = rest;
	}
	out.push(samples);
	out
}

/// How far above the background a voice stands at the least. Low on purpose:
/// words that are dropped are worse than one nobody said, which can be seen in
/// the draft. At 8 dB, one phrase in eight was dropped over loud noise.
const VOICE_DB: f32 = 4.0;

/// Whether somebody may be speaking in `samples`: for a tenth of a second they
/// are above their own background. Steady noise is not, nor is a click.
pub fn has_voice(samples: &[f32]) -> bool {
	let loudness: Vec<f32> =
		samples.as_chunks::<{ WINDOW / 2 }>().0.iter().map(|w| decibels(w)).collect();
	let mut sorted = loudness.clone();
	sorted.sort_by(f32::total_cmp);
	let Some(background) = sorted.get(sorted.len() / 10) else { return false };
	let voice = (background + VOICE_DB).max(-60.0);
	loudness.windows(2).any(|pair| pair.iter().all(|db| *db > voice))
}

/// How loud `samples` are, from 0 at -60 dB to 1 at -10 dB: the range a voice
/// moves in, so the meter moves with it.
pub fn level(samples: &[f32]) -> f32 {
	((decibels(samples) + 60.0) / 50.0).clamp(0.0, 1.0)
}

fn decibels(samples: &[f32]) -> f32 {
	20.0 * rms(samples).max(1e-6).log10()
}

fn rms(samples: &[f32]) -> f32 {
	(samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32).sqrt()
}

#[cfg(test)]
mod tests {
	use super::*;

	fn tone(hz: f32, rate: u32, seconds: f32) -> Vec<f32> {
		(0..(rate as f32 * seconds) as usize)
			.map(|i| 0.5 * (2.0 * PI * hz * i as f32 / rate as f32).sin())
			.collect()
	}

	#[test]
	fn resampling_keeps_a_voice_and_drops_what_would_alias() {
		for rate in [48_000, 44_100, 8_000] {
			let voice = resample(&tone(440.0, rate, 1.0), rate);
			assert!((voice.len() as i32 - RATE as i32).abs() <= 1, "{rate}: {}", voice.len());
			let expected = tone(440.0, RATE, 1.0);
			let middle = 1_000..15_000;
			let off = voice[middle.clone()]
				.iter()
				.zip(&expected[middle])
				.map(|(a, b)| (a - b).abs())
				.fold(0.0, f32::max);
			assert!(off < 0.01, "{rate}: {off}");
		}
		let hiss = resample(&tone(12_000.0, 48_000, 1.0), 48_000);
		assert!(rms(&hiss[1_000..15_000]) < 0.005);
		assert_eq!(resample(&[0.1, 0.2], RATE), [0.1, 0.2]);
		assert!(resample(&[], 48_000).is_empty());
	}

	#[test]
	fn long_speech_is_cut_in_its_pauses_and_loses_nothing() {
		let mut speech = tone(200.0, RATE, 70.0);
		let pause = 27 * RATE as usize;
		speech[pause..pause + 4_800].fill(0.0);
		let cut = pieces(&speech);
		assert_eq!(cut.iter().map(|p| p.len()).sum::<usize>(), speech.len());
		assert!(cut.iter().all(|p| p.len() <= LONGEST));
		assert!((pause..pause + 4_800).contains(&cut[0].len()), "{}", cut[0].len());
		assert_eq!(pieces(&speech[..LONGEST]).len(), 1);
	}

	#[test]
	fn the_meter_covers_a_voice() {
		assert_eq!(level(&[]), 0.0);
		assert_eq!(level(&[0.0; 100]), 0.0);
		assert!((0.4..0.9).contains(&level(&[0.03; 100])));
		assert_eq!(level(&[0.9; 100]), 1.0);
	}
	#[test]
	fn a_voice_is_told_from_silence_noise_and_clicks() {
		let noise = |level: f32| -> Vec<f32> {
			let mut seed = 1u32;
			(0..2 * RATE)
				.map(|_| {
					seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
					(seed as f32 / u32::MAX as f32 - 0.5) * level
				})
				.collect()
		};
		assert!(!has_voice(&[]));
		assert!(!has_voice(&vec![0.0; 2 * RATE as usize]));
		assert!(!has_voice(&noise(0.001)));
		assert!(!has_voice(&noise(0.2)));

		let mut click = noise(0.01);
		click[RATE as usize..][..80].fill(0.5);
		assert!(!has_voice(&click));

		let mut spoken = noise(0.01);
		let word = tone(200.0, RATE, 0.2);
		spoken[RATE as usize..][..word.len()].copy_from_slice(&word);
		assert!(has_voice(&spoken));
	}
}
